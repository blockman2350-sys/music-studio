/* Music Studio frontend — talks to /api/* on the local backend. */

const $ = (id) => document.getElementById(id);

const els = {
  enginePill: $('enginePill'),
  engineText: $('engineText'),
  modeSeg: $('modeSeg'),
  modelSelect: $('modelSelect'),
  styleInput: $('styleInput'),
  lyricsInput: $('lyricsInput'),
  lyricsField: $('lyricsField'),
  coverField: $('coverField'),
  audioFile: $('audioFile'),
  audioName: $('audioName'),
  durationInput: $('durationInput'),
  seedInput: $('seedInput'),
  cotField: $('cotField'),
  cotSelect: $('cotSelect'),
  stepsField: $('stepsField'),
  stepsInput: $('stepsInput'),
  guidanceField: $('guidanceField'),
  guidanceInput: $('guidanceInput'),
  negativeInput: $('negativeInput'),
  generateBtn: $('generateBtn'),
  btnLabel: document.querySelector('.btn-label'),
  btnSpinner: document.querySelector('.btn-spinner'),
  player: $('player'),
  downloadBtn: $('downloadBtn'),
  stopBtn: $('stopBtn'),
  progressWrap: $('progressWrap'),
  progressFill: $('progressFill'),
  progressText: $('progressText'),
  elapsedText: $('elapsedText'),
  engineLog: $('engineLog'),
  artTile: $('artTile'),
  waveCanvas: $('waveCanvas'),
  nowTitle: $('nowTitle'),
  nowMeta: $('nowMeta'),
  trackGrid: $('trackGrid'),
  emptyMsg: $('emptyMsg'),
};

let mode = 'song';
let generating = false;
let genStart = 0;
let genTimer = null;
let statusTimer = null;
let currentFile = null;
let waveCtx = null;
let waveAnim = null;

// ---------------------------------------------------------------- mode UI

function currentModel() {
  return els.modelSelect.value;
}

function syncModeUI() {
  const isAce = currentModel() === 'ace-step';
  const isCover = mode === 'cover';

  // Cover requires ACE-Step (its cover/edit routes); YuE2 can't do it.
  if (isCover && !isAce) {
    els.modelSelect.value = 'ace-step';
  }
  const aceNow = currentModel() === 'ace-step';

  els.coverField.hidden = !isCover;
  els.lyricsField.style.display = isCover ? 'none' : '';
  // YuE2 uses cot; ACE-Step uses diffusion steps + guidance.
  els.cotField.style.display = !aceNow ? '' : 'none';
  els.stepsField.hidden = aceNow ? false : true;
  els.guidanceField.hidden = aceNow ? false : true;
  els.negativeInput.closest('.field').style.display = aceNow ? '' : 'none';
  els.styleInput.placeholder = isCover
    ? 'Cover style, e.g. "acoustic coffeehouse cover, soft guitar"'
    : isCover === false && mode === 'instrumental'
      ? 'Instrumental style, e.g. "lo-fi hip hop beat, jazzy piano, no vocals"'
      : 'e.g. dreamy synth-pop, female vocals, 100 bpm';
}

els.modeSeg.addEventListener('click', (e) => {
  const btn = e.target.closest('.seg-btn');
  if (!btn) return;
  mode = btn.dataset.mode;
  document.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
  syncModeUI();
});

els.modelSelect.addEventListener('change', syncModeUI);
els.audioFile.addEventListener('change', () => {
  const f = els.audioFile.files[0];
  els.audioName.textContent = f ? `${f.name} (${(f.size / 1024 / 1024).toFixed(1)} MB)` : 'No file chosen';
});

// ---------------------------------------------------------------- status

async function pollStatus() {
  try {
    const s = await (await fetch('/api/status')).json();
    const pill = els.enginePill;
    pill.classList.remove('ready', 'error');
    if (s.ready) {
      pill.classList.add('ready');
      els.engineText.textContent = `engine ready · ${s.backend}`;
    } else if (s.last_error) {
      pill.classList.add('error');
      els.engineText.textContent = 'engine error — see log';
    } else {
      els.engineText.textContent = 'engine starting…';
    }
    if (generating && s.log && s.log.length) {
      els.engineLog.textContent = s.log.slice(-6).join('\n');
      els.engineLog.scrollTop = els.engineLog.scrollHeight;
    }
  } catch {
    els.engineText.textContent = 'backend unreachable';
  }
}

// ---------------------------------------------------------------- generate

function fmtTime(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function startProgress() {
  genStart = Date.now();
  els.progressWrap.hidden = false;
  els.progressText.textContent = 'generating — first run also loads the model, be patient';
  genTimer = setInterval(() => {
    els.elapsedText.textContent = fmtTime((Date.now() - genStart) / 1000);
  }, 1000);
  statusTimer = setInterval(pollStatus, 2500);
}

function stopProgress() {
  clearInterval(genTimer);
  clearInterval(statusTimer);
  els.progressWrap.hidden = true;
}

async function fileToBase64(file) {
  const buf = await file.arrayBuffer();
  let binary = '';
  const bytes = new Uint8Array(buf);
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function generate() {
  if (generating) return;

  const isCover = mode === 'cover';
  const isInstrumental = mode === 'instrumental';
  const style = els.styleInput.value.trim();
  const lyrics = els.lyricsInput.value.trim();

  if (!isCover && !style && !lyrics) {
    alert('Give the model a style prompt or some lyrics first.');
    return;
  }
  if (isCover && !els.audioFile.files[0]) {
    alert('Choose a source audio file for the cover.');
    return;
  }

  generating = true;
  els.generateBtn.disabled = true;
  els.btnLabel.textContent = 'Generating…';
  els.btnSpinner.hidden = false;
  els.stopBtn.hidden = false;
  startProgress();

  const model = currentModel();
  const request = {};

  if (model === 'yue2') {
    // YuE2: text carries the lyrics (empty = instrumental); style in options.style.
    if (lyrics) request.text = lyrics;
    request.options = {
      style: style || 'instrumental, no vocals',
      cot: els.cotSelect.value,
    };
  } else {
    // ACE-Step: text is the prompt; lyrics + route via options/fields.
    request.text = style || (isCover ? 'a cover of the source audio' : 'a song');
    if (lyrics) request.lyrics = lyrics;
    const options = {};
    if (isCover) options.route = 'cover';
    else if (isInstrumental) options.route = 'text2music';
    const steps = parseInt(els.stepsInput.value, 10);
    if (!isNaN(steps) && steps > 0) options.num_inference_steps = steps;
    const guidance = parseFloat(els.guidanceInput.value);
    if (!isNaN(guidance) && guidance > 0) options.guidance_scale = guidance;
    const neg = els.negativeInput.value.trim();
    if (neg) options.negative_prompt = neg;
    if (Object.keys(options).length) request.options = options;
  }

  // duration_sec is only a declared option for ACE-Step; YuE2 has none.
  if (model === 'ace-step') {
    const duration = parseInt(els.durationInput.value, 10);
    if (!isNaN(duration) && duration > 0) request.duration_sec = duration;
  }
  const seed = parseInt(els.seedInput.value, 10);
  if (!isNaN(seed)) request.seed = seed;

  const payload = { model, request };
  if (isCover) {
    payload.audio_base64 = await fileToBase64(els.audioFile.files[0]);
  }

  try {
    const res = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(data.error || data.result?.error?.message || `HTTP ${res.status}`);
    }
    const files = data.files || [];
    if (files.length) {
      playFile(files[0], friendlyName());
      refreshLibrary();
    } else {
      alert('Generation finished but no audio was returned.');
    }
  } catch (e) {
    alert(`Generation failed: ${e.message}`);
  } finally {
    generating = false;
    els.generateBtn.disabled = false;
    els.btnLabel.textContent = 'Generate';
    els.btnSpinner.hidden = true;
    els.stopBtn.hidden = true;
    stopProgress();
    pollStatus();
  }
}

function friendlyName() {
  const style = els.styleInput.value.trim().slice(0, 40) || 'untitled';
  return `${mode}-${currentModel()}-${style.replace(/[^\w]+/g, '-').toLowerCase()}`;
}

els.generateBtn.addEventListener('click', generate);
els.stopBtn.addEventListener('click', () => {
  els.player.pause();
  els.player.removeAttribute('src');
});

// ---------------------------------------------------------------- playback

function playFile(name, title) {
  const url = `/api/files/${encodeURIComponent(name)}`;
  currentFile = name;
  els.player.src = url;
  els.player.play().catch(() => {});
  els.nowTitle.textContent = title || name;
  els.nowMeta.textContent = name;
  els.downloadBtn.href = url;
  els.downloadBtn.setAttribute('download', name);
  drawWave(url);
  markPlaying(name);
}

function drawWave(url) {
  const canvas = els.waveCanvas;
  const ctx = canvas.getContext('2d');
  canvas.width = canvas.clientWidth * devicePixelRatio;
  canvas.height = canvas.clientHeight * devicePixelRatio;

  fetch(url)
    .then((r) => r.arrayBuffer())
    .then((ab) => new AudioContext().decodeAudioData(ab))
    .then((audioBuf) => {
      const data = audioBuf.getChannelData(0);
      const bars = Math.floor(canvas.width / 6);
      const step = Math.floor(data.length / bars);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      for (let i = 0; i < bars; i++) {
        let peak = 0;
        for (let j = 0; j < step; j += 16) {
          const v = Math.abs(data[i * step + j] || 0);
          if (v > peak) peak = v;
        }
        const h = Math.max(2, peak * canvas.height * 0.9);
        ctx.fillRect(i * 6, (canvas.height - h) / 2, 3, h);
      }
    })
    .catch(() => {});
}

// ---------------------------------------------------------------- library

async function refreshLibrary() {
  try {
    const { files } = await (await fetch('/api/files')).json();
    els.trackGrid.innerHTML = '';
    if (!files.length) {
      els.trackGrid.appendChild(els.emptyMsg);
      els.emptyMsg.style.display = '';
      return;
    }
    els.emptyMsg.style.display = 'none';
    for (const f of files.slice(0, 60)) {
      const card = document.createElement('div');
      card.className = 'track';
      card.style.setProperty('--h', (hash(f.name) % 360));
      const d = new Date(f.mtime);
      card.innerHTML = `
        <div class="thumb">&#9834;</div>
        <div class="tname" title="${f.name}">${f.name}</div>
        <div class="tsub">${(f.size / 1024 / 1024).toFixed(1)} MB &middot; ${d.toLocaleString()}</div>
        <div class="trow">
          <button class="tbtn play">Play</button>
          <a class="tbtn" href="/api/files/${encodeURIComponent(f.name)}" download>Save</a>
          <button class="tbtn del">Del</button>
        </div>`;
      card.querySelector('.play').addEventListener('click', () => {
        playFile(f.name, f.name);
      });
      card.querySelector('.del').addEventListener('click', async () => {
        await fetch(`/api/files/${encodeURIComponent(f.name)}`, { method: 'DELETE' });
        if (currentFile === f.name) {
          els.player.removeAttribute('src');
          currentFile = null;
        }
        refreshLibrary();
      });
      els.trackGrid.appendChild(card);
    }
  } catch {}
}

function hash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

function markPlaying(name) {
  document.querySelectorAll('.track').forEach((t) => t.classList.remove('playing'));
}

// ---------------------------------------------------------------- boot

syncModeUI();
pollStatus();
setInterval(pollStatus, 8000);
refreshLibrary();
