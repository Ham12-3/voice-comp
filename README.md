# voice-comp

A desktop voice buddy that lives next to your cursor. Hold a hotkey, talk, and it answers out loud. It can see your screen and either point at things (Guide mode) or do the task for you (Do mode).

- Spec: [docs/PROMPT.md](docs/PROMPT.md)
- Changes from the spec, and the docs we checked: [docs/decisions.md](docs/decisions.md)
- Current milestone: **M0** (skeleton and permissions). Checklist: [docs/M0-acceptance.md](docs/M0-acceptance.md)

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

## Layout

```
src/main        Electron main process: app, tray, overlay window, permissions, IPC
src/preload     Exposes a small typed API (window.buddy) to the renderers
src/shared      Types and pure logic used by every process
src/renderer    overlay/ (buddy cursor) and panel/ (permissions, later settings)
tests           Unit tests (vitest)
```
