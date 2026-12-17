# Decisions and doc checks

Changes to the original spec (`docs/PROMPT.md`), agreed on 2026-12-17, with the reason for each.

## Stack changes

| Spec said | We use | Why |
|---|---|---|
| nut.js | `@jitsi/robotjs` behind `InputExecutor` | The free nut.js npm packages were withdrawn in 2024 (paid registry only). The community fork `@nut-tree-fork/nut-js` has had no release since March 2025. `@jitsi/robotjs` is maintained and ships prebuilt binaries for darwin-arm64 and win32-x64. |
| keytar | Electron `safeStorage` (async API) | keytar was archived in 2022. In Electron 45 the sync `safeStorage` functions are deprecated, so use `encryptStringAsync` / `decryptStringAsync`. |
| `setContentProtection` hides the overlay from screenshots | Windows: content protection. macOS: hide the overlay for the moment of each capture. | On macOS 15+ ScreenCaptureKit can still capture protected windows, and recent Electron shows them as black boxes. |
| Electron + Vite | `electron-vite` for dev and build | Electron Forge still labels its Vite support experimental. Packaging (electron-builder or Forge) is decided at M6. |

## Things that hold, with gotchas

- **uiohook-napi 1.5.5:** prebuilt for darwin-arm64 and win32-x64, and gives global key down and key up. It is lightly maintained, with open reports of a macOS startup deadlock. It sits behind an interface. Fallback: a small native helper (CGEventTap on macOS, `WH_KEYBOARD_LL` on Windows). On macOS it needs Accessibility, and possibly Input Monitoring.
- **Deepgram Flux:** `wss://api.deepgram.com/v2/listen`, model `flux-general-en`, `linear16` at 16 kHz in 80 ms chunks. Events arrive as `TurnInfo` (`StartOfTurn`, `EagerEndOfTurn`, `TurnResumed`, `EndOfTurn`). On push-to-talk release, send `ForceEndTurn`. The JS SDK connects with `client.listen.v2.connect(...)`.
- **ElevenLabs:** `eleven_flash_v2_5` on `wss://api.elevenlabs.io/v1/text-to-speech/{voice_id}/stream-input?model_id=eleven_flash_v2_5&output_format=pcm_16000`. Always set `model_id`, because the endpoint otherwise defaults to `eleven_multilingual_v2`. The newer `eleven_v4_turbo` works only on the dialogue WebSocket.
- **sharp 0.35:** works in the Electron main process. Unpack it from asar when packaging.

## Claude API notes for later milestones

- **Computer use toolset:** confirmed: `computer_toolset_20260801`, no beta header, 17 members, `toolset_name: "computer"` on every result, run actions in order and stop at the first failure. The later-action error text is exactly `Not executed: an earlier computer action in this turn failed.`
- **Image limits:** 2,576 px long edge and 4,784 visual tokens. Images are rejected, not resized.
- **The toolset's token overhead is not in the docs.** Measure it with `count_tokens` (M3).
- **Screenshot pruning (M3):** on Haiku 5.5 and Sonnet 5.5, removing an old screenshot invalidates every later thinking block. Use the docs' pattern instead: keep the last 3 screenshots and prune in batches every ~25 turns. Set `prefix_mismatch_behavior: "drop_block"` and use `thinking: {type: "adaptive"}`. Use at most 4 cache breakpoints: one after the system prompt and tools, plus up to 3 on recent `tool_result`s.
- **Thinking:** Sonnet 5.5 cannot disable thinking. The nearest option is `{type: "between_tools"}`, at effort `high` or below. Haiku 5.5 defaults to effort `medium`. Thinking text is hidden by default; use `display: "summarized"` to see it.
