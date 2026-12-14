#!/usr/bin/env node
/**
 * Music Studio backend.
 *
 * - Locates the audio.cpp engine binaries installed under <root>/runtime
 * - Generates an audiocpp_server config for the installed music models
 * - Spawns audiocpp_server and waits for /health
 * - Serves the web UI (app/public) and proxies generation requests to the
 *   engine's /v1/tasks/run endpoint, saving produced WAVs to outputs/
 */

const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const PUBLIC_DIR = path.join(ROOT, 'app', 'public');
const RUNTIME_DIR = path.join(ROOT, 'runtime');
const MODELS_DIR = path.join(ROOT, 'models');
const OUTPUTS_DIR = path.join(ROOT, 'outputs');
const UPLOADS_DIR = path.join(OUTPUTS_DIR, 'uploads');
const CONFIG_PATH = path.join(RUNTIME_DIR, 'server.json');
const ENGINE_NAME = process.platform === 'win32' ? 'audiocpp_server.exe' : 'audiocpp_server';

const PORT = parseInt(process.env.PORT || '0', 10);
const ENGINE_PORT = parseInt(process.env.ENGINE_PORT || '0', 10);
const MAX_BODY = 500 * 1024 * 1024; // 500 MiB for uploads with inline audio

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

function findFile(dir, name, depth = 0) {
  if (depth > 6) return null;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isFile() && e.name === name) return p;
    if (e.isDirectory()) {
      const found = findFile(p, name, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function defaultBackend() {
  if (process.env.AUDIOCPP_BACKEND) return process.env.AUDIOCPP_BACKEND;
  if (process.platform === 'darwin') return process.arch === 'arm64' ? 'metal' : 'cpu';
  if (process.platform === 'win32') return 'vulkan';
  return 'vulkan';
}

function sanitize(line) {
  return String(line).replace(/https?:\/\//g, '');
}

// ---------------------------------------------------------------------------
// Engine lifecycle
// ---------------------------------------------------------------------------

const state = {
  engine: null,
  enginePort: 0,
  backend: defaultBackend(),
  ready: false,
  models: [],
  logLines: [],
  startedAt: null,
  lastError: null,
};

function pushLog(line) {
  state.logLines.push(sanitize(line));
  if (state.logLines.length > 300) state.logLines.shift();
}

function modelEntries() {
  const entries = [];
  const yue2 = path.join(MODELS_DIR, 'Yue2-3B-GGUF');
  if (fs.existsSync(path.join(yue2, 'yue2-3b-q8_0.gguf')) && fs.existsSync(path.join(yue2, 'yue2-vae-f16.gguf'))) {
    entries.push({
      id: 'yue2',
      family: 'yue2',
      path: yue2,
      task: 'gen',
      mode: 'offline',
    });
  }
  const ace = path.join(MODELS_DIR, 'ACE-Step1.5-GGUF', 'turbo');
  if (fs.existsSync(path.join(ace, 'ace-step-1.5-turbo-q8_0.gguf'))) {
    entries.push({
      id: 'ace-step',
      family: 'ace_step',
      path: ace,
      task: 'gen',
      mode: 'offline',
      session_options: {
        'ace_step.mem_saver': true,
      },
    });
  }
  return entries;
}

async function writeConfig(port) {
  const models = modelEntries();
  state.models = models.map((m) => m.id);
  const config = {
    host: '127.0.0.1',
    port,
    backend: state.backend,
    lazy_load: true,
    max_loaded_models: 1,
    models,
  };
  await fsp.mkdir(RUNTIME_DIR, { recursive: true });
  await fsp.writeFile(CONFIG_PATH, JSON.stringify(config, null, 2));
  return config;
}

async function waitForHealth(port, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      if (res.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

async function startEngine() {
  const exe = findFile(RUNTIME_DIR, ENGINE_NAME);
  if (!exe) {
    state.lastError = 'audio.cpp engine not found. Run Install first.';
    log('ERROR:', state.lastError);
    return false;
  }
  state.enginePort = ENGINE_PORT || (await freePort());
  await writeConfig(state.enginePort);

  const args = ['--config', CONFIG_PATH, '--log'];
  log(`starting engine: ${exe} ${args.join(' ')} (backend=${state.backend})`);
  state.engine = spawn(exe, args, {
    cwd: path.dirname(exe),
    env: { ...process.env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  state.startedAt = new Date().toISOString();

  const onData = (chunk) => {
    for (const line of chunk.toString().split(/\r?\n/)) {
      const t = line.trim();
      // The engine floods stdout with per-op timing and shader-compile
      // noise; keep the visible log for anything actionable.
      if (!t || t.startsWith('[TIMING') || t.startsWith('ggml_')) continue;
      pushLog(t);
    }
  };
  state.engine.stdout.on('data', onData);
  state.engine.stderr.on('data', onData);
  state.engine.on('exit', (code) => {
    state.ready = false;
    pushLog(`engine exited with code ${code}`);
    log(`engine exited with code ${code}`);
  });

  const ok = await waitForHealth(state.enginePort);
  if (!ok) {
    state.lastError = 'audio.cpp engine did not become ready. See engine log.';
    return false;
  }
  state.ready = true;
  state.lastError = null;
  log(`engine ready on port ${state.enginePort}`);
  return true;
}

// Retry once with CPU if the preferred backend fails to come up.
async function ensureEngine() {
  if (state.ready) return true;
  if (state.engine && state.engine.exitCode === null) {
    // still starting
    return waitForHealth(state.enginePort, 120000);
  }
  const ok = await startEngine();
  if (ok) return true;
  if (state.backend !== 'cpu') {
    log(`backend ${state.backend} failed; retrying with cpu`);
    if (state.engine) {
      const old = state.engine;
      await new Promise((resolve) => {
        old.once('exit', resolve);
        try { old.kill(); } catch { resolve(); }
        setTimeout(resolve, 5000);
      });
      state.engine = null;
    }
    state.backend = 'cpu';
    return startEngine();
  }
  return false;
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function sendError(res, code, message) {
  sendJson(res, code, { error: { message, type: 'server_error' } });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.webm': 'audio/webm',
  '.woff2': 'font/woff2',
};

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) {
    sendError(res, 403, 'forbidden');
    return;
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      // SPA fallback
      const idx = path.join(PUBLIC_DIR, 'index.html');
      fs.readFile(idx, (e2, data) => {
        if (e2) { sendError(res, 404, 'not found'); return; }
        res.writeHead(200, { 'Content-Type': MIME['.html'] });
        res.end(data);
      });
      return;
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
}

// ---------------------------------------------------------------------------
// Audio file helpers
// ---------------------------------------------------------------------------

async function listOutputs() {
  try {
    const files = await fsp.readdir(OUTPUTS_DIR);
    const out = [];
    for (const f of files) {
      if (f === 'uploads' || path.extname(f).toLowerCase() !== '.wav') continue;
      const st = await fsp.stat(path.join(OUTPUTS_DIR, f));
      out.push({ name: f, size: st.size, mtime: st.mtimeMs });
    }
    return out.sort((a, b) => b.mtime - a.mtime);
  } catch {
    return [];
  }
}

function transcodeToWav(inputPath, outputPath) {
  return new Promise((resolve, reject) => {
    execFile('ffmpeg', [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-i', inputPath,
      '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le',
      outputPath,
    ], (err) => (err ? reject(err) : resolve()));
  });
}

// Serialize generation requests so the engine never sees concurrent jobs.
let queue = Promise.resolve();
function enqueue(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

// ---------------------------------------------------------------------------
// API handlers
// ---------------------------------------------------------------------------

async function handleStatus(res) {
  sendJson(res, 200, {
    ready: state.ready,
    backend: state.backend,
    engine_port: state.enginePort,
    models: state.models,
    started_at: state.startedAt,
    last_error: state.lastError,
    log: state.logLines.slice(-8),
  });
}

async function handleModels(res) {
  try {
    const r = await fetch(`http://127.0.0.1:${state.enginePort}/v1/models?include_params=true`);
    const text = await r.text();
    res.writeHead(r.status, { 'Content-Type': 'application/json' });
    res.end(text);
  } catch (e) {
    sendError(res, 502, `engine unreachable: ${e.message}`);
  }
}

async function handleFiles(req, res, pathname) {
  if (req.method === 'GET' && pathname === '/api/files') {
    sendJson(res, 200, { files: await listOutputs() });
    return;
  }
  const m = pathname.match(/^\/api\/files\/(.+)$/);
  if (!m) {
    sendError(res, 404, 'not found');
    return;
  }
  const name = path.basename(decodeURIComponent(m[1]));
  if (req.method === 'GET' || req.method === 'HEAD') {
    const file = path.join(OUTPUTS_DIR, name);
    if (path.dirname(file) !== OUTPUTS_DIR || path.extname(name).toLowerCase() !== '.wav') {
      sendError(res, 404, 'not found');
      return;
    }
    let st;
    try { st = await fsp.stat(file); } catch {
      sendError(res, 404, 'not found');
      return;
    }
    const headers = {
      'Content-Type': 'audio/wav',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-cache',
    };
    const range = req.headers.range;
    const rm = range && range.match(/bytes=(\d*)-(\d*)/);
    if (rm && (rm[1] || rm[2])) {
      let start = rm[1] ? parseInt(rm[1], 10) : Math.max(0, st.size - parseInt(rm[2], 10));
      let end = rm[1] && rm[2] ? parseInt(rm[2], 10) : st.size - 1;
      end = Math.min(end, st.size - 1);
      if (start > end || start >= st.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        ...headers,
        'Content-Range': `bytes ${start}-${end}/${st.size}`,
        'Content-Length': end - start + 1,
      });
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(file, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Length': st.size });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(file).pipe(res);
    return;
  }
  if (req.method === 'DELETE') {
    try {
      await fsp.unlink(path.join(OUTPUTS_DIR, name));
      sendJson(res, 200, { ok: true });
    } catch {
      sendError(res, 404, 'file not found');
    }
    return;
  }
  sendError(res, 404, 'not found');
}

async function saveResultAudio(result, tag) {
  const saved = [];
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const base = `${stamp}-${tag}`;
  if (typeof result.audio === 'string' && result.audio) {
    const buf = Buffer.from(result.audio, 'base64');
    const name = `${base}.wav`;
    await fsp.writeFile(path.join(OUTPUTS_DIR, name), buf);
    result.audio_url = `/api/files/${encodeURIComponent(name)}`;
    saved.push(name);
    delete result.audio;
  }
  if (Array.isArray(result.named_audio_outputs)) {
    for (let i = 0; i < result.named_audio_outputs.length; i++) {
      const item = result.named_audio_outputs[i];
      const b64 = item.audio || item.data;
      if (typeof b64 === 'string' && b64) {
        const name = `${base}-${(item.name || item.id || 'take' + (i + 1)).replace(/[^\w.-]+/g, '_')}.wav`;
        await fsp.writeFile(path.join(OUTPUTS_DIR, name), Buffer.from(b64, 'base64'));
        item.audio_url = `/api/files/${encodeURIComponent(name)}`;
        delete item.audio;
        delete item.data;
        saved.push(name);
      }
    }
  }
  return saved;
}

async function handleGenerate(req, res) {
  const body = JSON.parse((await readBody(req)).toString('utf8'));
  const model = body.model;
  const request = body.request && typeof body.request === 'object' ? { ...body.request } : {};
  if (!model || typeof model !== 'string') {
    sendError(res, 400, 'missing model');
    return;
  }
  if (!state.models.includes(model)) {
    sendError(res, 400, `unknown model "${model}". Available: ${state.models.join(', ') || 'none'}`);
    return;
  }

  // Optional inline source audio (covers / edits): decode, transcode to WAV.
  if (typeof body.audio_base64 === 'string' && body.audio_base64) {
    await fsp.mkdir(UPLOADS_DIR, { recursive: true });
    const id = crypto.randomUUID();
    const rawName = `${id}.audio`;
    const wavName = `${id}.wav`;
    const rawPath = path.join(UPLOADS_DIR, rawName);
    const wavPath = path.join(UPLOADS_DIR, wavName);
    const b64 = body.audio_base64.replace(/^data:[^;]+;base64,/, '');
    await fsp.writeFile(rawPath, Buffer.from(b64, 'base64'));
    try {
      await transcodeToWav(rawPath, wavPath);
    } catch (e) {
      // If ffmpeg fails but the upload already looks like WAV, use it directly.
      const head = await fsp.readFile(rawPath).then((b) => b.subarray(0, 4).toString('latin1')).catch(() => '');
      if (head !== 'RIFF') {
        sendError(res, 400, `could not decode uploaded audio: ${e.message}`);
        return;
      }
      await fsp.rename(rawPath, wavPath);
    }
    request.audio = wavPath;
  }

  const payload = { model, request };
  if (typeof body.busy_timeout_ms === 'number') payload.busy_timeout_ms = body.busy_timeout_ms;
  log(`generate request: model=${model} keys=${Object.keys(request).join(',')}`);

  const out = await enqueue(async () => {
    const { status, text } = await postJson(`http://127.0.0.1:${state.enginePort}/v1/tasks/run`, payload);
    let json;
    try { json = JSON.parse(text); } catch { json = { raw: text }; }
    if (status < 200 || status >= 300) {
      const msg = json && json.error && json.error.message ? json.error.message : text.slice(0, 500);
      log(`engine error ${status}: ${msg}`);
      return { ok: false, status, error: msg };
    }
    if (json && json.error) {
      log(`engine task error: ${JSON.stringify(json.error).slice(0, 500)}`);
      return { ok: false, status: 500, error: json.error.message || 'engine task failed' };
    }
    const saved = await saveResultAudio(json, model);
    log(`generate done: saved=${saved.join(',') || 'none'}`);
    return { ok: true, result: json, files: saved };
  });

  if (!out.ok) {
    sendJson(res, out.status || 500, { ok: false, error: out.error });
    return;
  }
  sendJson(res, 200, out);
}

// fetch() (undici) enforces a ~300s headers timeout that kills long
// generations, so use http.request which has no such limit.
function postJson(url, payload, timeoutMs = 60 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const data = Buffer.from(JSON.stringify(payload));
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': data.length,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('engine request timed out')));
    req.end(data);
  });
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;
  try {
    if (pathname === '/api/status') return await handleStatus(res);
    if (pathname === '/api/models') return await handleModels(res);
    if (pathname.startsWith('/api/files')) return await handleFiles(req, res, pathname);
    if (pathname === '/api/generate' && req.method === 'POST') {
      if (!(await ensureEngine())) {
        sendError(res, 503, state.lastError || 'engine not ready');
        return;
      }
      return await handleGenerate(req, res);
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      return serveStatic(req, res, pathname);
    }
    sendError(res, 404, 'not found');
  } catch (e) {
    log('request error:', e);
    if (!res.headersSent) sendError(res, 500, e.message || 'internal error');
    else res.end();
  }
});

async function main() {
  await fsp.mkdir(OUTPUTS_DIR, { recursive: true });
  await fsp.mkdir(UPLOADS_DIR, { recursive: true });

  // Warm up the engine in the background so the first generation is faster.
  ensureEngine().catch((e) => log('engine warmup failed:', e.message));

  const listenPort = PORT || (await freePort());
  server.listen(listenPort, '127.0.0.1', () => {
    log(`Music Studio listening at http://127.0.0.1:${listenPort}`);
    console.log(`Music Studio ready: http://127.0.0.1:${listenPort}`);
  });
}

main().catch((e) => {
  console.error('fatal:', e);
  process.exit(1);
});
