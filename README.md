# Music Studio

A local AI song generation studio powered by [audio.cpp](https://github.com/0xShug0/audio.cpp). Generate full songs with vocals from lyrics and style prompts, instrumentals, and covers/remixes of your own audio — entirely on-device.

[![Install with Pinokio](https://badges.pinokio.co/install.svg)](https://github.com/blockman2350-sys/music-studio)

## Features

- **Songs with vocals** — YuE2-3B turns lyrics + a style prompt into a full song (English vocals).
- **Instrumentals** — ACE-Step 1.5 Turbo generates music from a style prompt alone.
- **Covers & remixes** — ACE-Step's cover route re-imagines your own audio in a new style.
- **100% local** — no cloud APIs, no accounts. All inference runs on your machine through audio.cpp's native engine (Metal on Apple Silicon, Vulkan/CUDA-class backends elsewhere).
- **Low-VRAM friendly** — Q8_0 GGUF models with memory-saving session options.
- **Track library** — every generation is saved as a WAV you can play, download, or delete.

## Models

| Model | Used for | Size |
|---|---|---|
| YuE2-3B Q8_0 + VAE | Songs with vocals | ~4.6 GB |
| ACE-Step 1.5 Turbo Q8_0 | Songs, instrumentals, covers, edits | ~6.2 GB |

Models download automatically during **Install** from the official `audio-cpp` Hugging Face repositories.

## Usage

1. Click **Install** — downloads the audio.cpp engine for your platform and both model packages (~11 GB total, one-time).
2. Click **Start**, then **Open Music Studio**.
3. Pick a mode:
   - **Song** — style prompt + optional lyrics → vocal song (YuE2 or ACE-Step).
   - **Instrumental** — style prompt only → no vocals (ACE-Step recommended).
   - **Cover** — upload any audio file + describe the new style → ACE-Step cover (ACE-Step only).
4. Press **Generate**. First generation also loads the model into memory, so it is slower; later takes reuse the loaded model.
5. Play, download, or find tracks again under **Your tracks**.

### Tips

- YuE2 works best with structured lyrics (`[Verse]`, `[Chorus]`). Empty lyrics produce an instrumental.
- ACE-Step accepts 50+ lyric languages; leave lyrics empty for instrumentals.
- `cot=off` is the fastest YuE2 mode; `full` gives the model a symbolic plan for better structure.
- Generation time depends heavily on hardware — expect minutes, not seconds, on CPU or low-VRAM machines.

## How it works

```
install.js   → downloads audio.cpp engine (GitHub Releases) + GGUF models (Hugging Face)
start.js     → runs app/server/index.js (Node, zero dependencies)
app/server   → manages audiocpp_server, proxies /v1/tasks/run, saves WAVs to outputs/
app/public   → the web UI (vanilla HTML/CSS/JS, no build step)
```

The backend writes a temporary `audiocpp_server` config pointing at the installed models, starts the engine, and exposes a small JSON API:

| Endpoint | Purpose |
|---|---|
| `GET /api/status` | Engine readiness, backend, recent engine log lines |
| `GET /api/models` | Engine model metadata (`/v1/models?include_params=true`) |
| `POST /api/generate` | Run a generation (`{model, request, audio_base64?}`) |
| `GET /api/files` | List generated WAVs |
| `GET /api/files/<name>` | Download/play a WAV |
| `DELETE /api/files/<name>` | Delete a WAV |

### Programmatic use

```bash
# status
curl http://127.0.0.1:<port>/api/status

# generate a song with YuE2 (lyrics in request.text, style in options.style)
curl http://127.0.0.1:<port>/api/generate -H 'Content-Type: application/json' -d '{
  "model": "yue2",
  "request": {
    "text": "[Verse]\nMorning light is calling.\n[Chorus]\nWe rise together.",
    "options": {"style": "English, indie pop, warm vocals", "cot": "off"},
    "seed": -1
  }
}'

# generate an instrumental with ACE-Step
curl http://127.0.0.1:<port>/api/generate -H 'Content-Type: application/json' -d '{
  "model": "ace-step",
  "request": {
    "text": "lo-fi hip hop beat, jazzy electric piano, vinyl crackle",
    "duration_sec": 60
  }
}'
```

Generated files land in `outputs/` and are also returned as `audio_url` values inside the JSON response.

## Platform support

| Platform | Engine build | Backend |
|---|---|---|
| macOS Apple Silicon | `macos-arm64-metal` | Metal |
| macOS Intel | `macos-x64-cpu` | CPU |
| Windows x64 | `windows-x64-vulkan` | Vulkan |
| Linux x64 | `ubuntu-x64-vulkan-portable` | Vulkan |
| Other Linux | `ubuntu-x64-cpu-portable` | CPU |

If the preferred backend fails to start, the server automatically retries once with the CPU backend.

## Reset / update

- **Reset** deletes `runtime/`, `models/`, and `outputs/` — run **Install** again afterwards.
- **Update** runs `git pull` when the folder is a git repository.

## Credits

- [audio.cpp](https://github.com/0xShug0/audio.cpp) — inference engine (MIT)
- [YuE2](https://github.com/multimodal-art-projection/YuE) — music generation model
- [ACE-Step](https://github.com/ace-step/ACE-Step) — music generation & editing model
- GGUF packages: [audio-cpp on Hugging Face](https://huggingface.co/audio-cpp)
