# voice-comp

A desktop voice buddy that lives next to your cursor. Hold a hotkey, talk, and it answers out loud. It can see your screen and either point at things (Guide mode) or do the task for you (Do mode).

- Spec: [docs/PROMPT.md](docs/PROMPT.md)
- Changes from the spec, and the docs we checked: [docs/decisions.md](docs/decisions.md)
- Done: **M0** (skeleton and permissions). Checklist: [docs/M0-acceptance.md](docs/M0-acceptance.md)
- Done: **M1** (voice loop). Checklist: [docs/M1-acceptance.md](docs/M1-acceptance.md)
- Done: **M2** to **M5** (Guide, Do, Safety, Speed). Checklists in [docs/](docs/)
- Current milestone: **M6** (Polish and Windows). Checklist: [docs/M6-acceptance.md](docs/M6-acceptance.md)
- Windows set-up: [docs/WINDOWS.md](docs/WINDOWS.md)

## API keys

Paste them in the app's window under **API keys**: Deepgram (speech-to-text), Claude, and optionally ElevenLabs (voice; without it the computer's built-in voice is used). For development, Claude can instead use an `ant auth login` sign-in, and any key can come from the `ANTHROPIC_API_KEY`, `DEEPGRAM_API_KEY` or `ELEVENLABS_API_KEY` environment variables.

## Requirements

- Node.js 22.12 or newer (LTS recommended). On the dev Mac, Node 24 lives in `~/.local/node`; put it on your PATH with `export PATH="$HOME/.local/node/bin:$PATH"`.
- macOS (first target) or Windows 11

`npm install` also downloads the Electron binary (the `postinstall` script runs `install-electron`).

## Run

```bash
npm install
```

```bash
npm run dev
```

## Check

```bash
npm run check
```

## Package

```bash
npm run dist:mac
```

```bash
npm run dist:win-zip
```

`npm run dist:win` makes a Windows installer, but only on Windows (or an Intel Mac). Output goes to `dist/`.

## Layout

```
src/main        Electron main process: app, tray, windows, permissions, IPC
  orchestrator.ts   the state machine (idle, listening, thinking, speaking)
  assistant.ts      wires providers, hotkey and overlay together
  agent/            Claude client, prompts, history, point tags
  screen/           capture, coordinates, pointing test
  voice/            STT (Deepgram), TTS (ElevenLabs, macOS say, Windows SAPI), hands-free, voices
  control/          input executor, safety gate, on-device text reading (macOS, Windows)
  settings.ts       saved choices (settings.json)
  hotkeys/          push to talk and Escape twice (uiohook-napi)
src/preload     Exposes a small typed API (window.buddy) to the renderers
src/shared      Types and pure logic used by every process
src/renderer    overlay/ (buddy, captions), panel/ (permissions, keys, settings, history, speed, log), audio/ (mic, playback)
tests           Unit tests (vitest)
```
