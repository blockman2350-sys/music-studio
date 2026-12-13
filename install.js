const path = require('path')

const RELEASE = "v0.9.8"
const BASE = `https://github.com/0xShug0/audio.cpp/releases/download/${RELEASE}`

module.exports = {
  run: [
    // ------------------------------------------------------------------
    // 1. Download and extract the audio.cpp engine for this platform.
    //    Prebuilt binaries: https://github.com/0xShug0/audio.cpp/releases
    // ------------------------------------------------------------------
    {
      when: "{{platform === 'darwin' && arch === 'arm64'}}",
      method: "shell.run",
      params: {
        path: ".",
        message: [
          "mkdir -p runtime",
          `curl -fL --retry 3 -o runtime/audio-engine.tar.gz ${BASE}/audio-v0.9.8-bin-macos-arm64-metal.tar.gz`,
          "tar -xzf runtime/audio-engine.tar.gz -C runtime",
          "rm -f runtime/audio-engine.tar.gz",
          "chmod -R +x runtime"
        ]
      }
    },
    {
      when: "{{platform === 'darwin' && arch !== 'arm64'}}",
      method: "shell.run",
      params: {
        path: ".",
        message: [
          "mkdir -p runtime",
          `curl -fL --retry 3 -o runtime/audio-engine.tar.gz ${BASE}/audio-v0.9.8-bin-macos-x64-cpu.tar.gz`,
          "tar -xzf runtime/audio-engine.tar.gz -C runtime",
          "rm -f runtime/audio-engine.tar.gz",
          "chmod -R +x runtime"
        ]
      }
    },
    {
      when: "{{platform === 'win32'}}",
      method: "shell.run",
      params: {
        path: ".",
        message: [
          "mkdir -p runtime",
          `curl -fL --retry 3 -o runtime/audio-engine.zip ${BASE}/audio-v0.9.8-bin-windows-x64-vulkan.zip`,
          "tar -xf runtime/audio-engine.zip -C runtime",
          "rm -f runtime/audio-engine.zip"
        ]
      }
    },
    {
      when: "{{platform === 'linux' && arch === 'x64'}}",
      method: "shell.run",
      params: {
        path: ".",
        message: [
          "mkdir -p runtime",
          `curl -fL --retry 3 -o runtime/audio-engine.tar.gz ${BASE}/audio-v0.9.8-bin-ubuntu-x64-vulkan-portable.tar.gz`,
          "tar -xzf runtime/audio-engine.tar.gz -C runtime",
          "rm -f runtime/audio-engine.tar.gz",
          "chmod -R +x runtime"
        ]
      }
    },
    {
      when: "{{platform === 'linux' && arch !== 'x64'}}",
      method: "shell.run",
      params: {
        path: ".",
        message: [
          "mkdir -p runtime",
          `curl -fL --retry 3 -o runtime/audio-engine.tar.gz ${BASE}/audio-v0.9.8-bin-ubuntu-x64-cpu-portable.tar.gz`,
          "tar -xzf runtime/audio-engine.tar.gz -C runtime",
          "rm -f runtime/audio-engine.tar.gz",
          "chmod -R +x runtime"
        ]
      }
    },

    // ------------------------------------------------------------------
    // 2. Download the music model packages from Hugging Face.
    //    YuE2-3B (songs with vocals) ~4.6 GB
    //    ACE-Step 1.5 Turbo (songs, instrumentals, covers, edits) ~6.2 GB
    // ------------------------------------------------------------------
    {
      method: "shell.run",
      params: {
        path: ".",
        message: [
          "hf download audio-cpp/Yue2-3B-GGUF --include \"yue2-3b-q8_0.gguf\" --include \"yue2-vae-f16.gguf\" --include \"sidecars/*\" --local-dir models/Yue2-3B-GGUF"
        ]
      }
    },
    {
      method: "shell.run",
      params: {
        path: ".",
        message: [
          "hf download audio-cpp/audio.cpp-gguf --include \"ACE-Step1.5-GGUF/turbo/ace-step-1.5-turbo-q8_0.gguf\" --local-dir models"
        ]
      }
    },

    // ------------------------------------------------------------------
    // 3. Create the outputs folder for generated tracks.
    // ------------------------------------------------------------------
    {
      method: "shell.run",
      params: {
        path: ".",
        message: [
          "mkdir -p outputs"
        ]
      }
    }
  ]
}
