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
- **Deepgram Flux:** `wss://api.deepgram.com/v2/listen`, model `flux-general-en`, `linear16` at 16 kHz in 80 ms chunks. Events arrive as `TurnInfo` (`StartOfTurn`, `EagerEndOfTurn`, `TurnResumed`, `EndOfTurn`). On push-to-talk release, send `ForceEndTurn`. We use a raw `ws` socket rather than the SDK, because the protocol is small and this keeps the frame path free of extra buffering.
- **ElevenLabs:** `eleven_flash_v2_5` on `wss://api.elevenlabs.io/v1/text-to-speech/{voice_id}/stream-input?model_id=eleven_flash_v2_5&output_format=pcm_24000`. Always set `model_id`, because the endpoint otherwise defaults to `eleven_multilingual_v2`. The newer `eleven_v4_turbo` works only on the dialogue WebSocket.
- **sharp:** not used. Electron's `desktopCapturer` already returns the screen scaled to the size we ask for, and `NativeImage` encodes PNG and JPEG, so a second native module would add packaging work for nothing. It can come back behind `ScreenService` if we need better resizing.

## Claude API notes for later milestones

- **Computer use toolset:** confirmed: `computer_toolset_20260801`, no beta header, 17 members, `toolset_name: "computer"` on every result, run actions in order and stop at the first failure. The later-action error text is exactly `Not executed: an earlier computer action in this turn failed.`
- **Image limits:** 2,576 px long edge and 4,784 visual tokens. Images are rejected, not resized.
- **The toolset's token overhead is not in the docs.** Measure it with `count_tokens` (M3).
- **Screenshot pruning (M3, superseded: see M3 choices):** on Haiku 5.5 and Sonnet 5.5, removing an old screenshot invalidates every later thinking block. Use the docs' pattern instead: keep the last 3 screenshots and prune in batches every ~25 turns. Set `prefix_mismatch_behavior: "drop_block"` and use `thinking: {type: "adaptive"}`. Use at most 4 cache breakpoints: one after the system prompt and tools, plus up to 3 on recent `tool_result`s.
- **Thinking:** Sonnet 5.5 cannot disable thinking. The nearest option is `{type: "between_tools"}`, at effort `high` or below. Haiku 5.5 defaults to effort `medium`. Thinking text is hidden by default; use `display: "summarized"` to see it.

## M1 choices

- **Push to talk:** Control + Option. A hold under 150 ms, or any other key pressed during the hold, cancels it so normal shortcuts still work. Escape twice within 1 s stops everything.
- **One socket per reply:** the ElevenLabs socket opens on hotkey down, while you are still talking, so the handshake is done before the first sentence. Each sentence is sent with `flush: true` so audio starts without waiting for more text.
- **Warm Claude connection:** on hotkey down we make a free `models.retrieve` call (at most every 30 s), so the real request reuses an open HTTPS connection.
- **Claude settings for voice:** `claude-haiku-5-5`, effort `low`, `max_tokens` 1024, a cached system prompt, the last 10 exchanges as text history.
- **Barge-in history:** when interrupted, the history keeps only the sentences that had started playing, followed by "…".
- **Offline voice:** macOS `say` renders each sentence to a WAV file in a temp folder, which is deleted afterwards. Windows SAPI comes in M6.
- **Microphone:** only the overlay window may use it, and only for audio (a session permission handler enforces this).

## M2 choices

- **Screenshot size:** long edge 1280 px (1280×720 on a 16:9 display). That is about 1,200 visual tokens and inside every model tier's limits, so Claude never resizes it and its coordinates map straight back: `screen = display.origin + pixel / scale`.
- **Hiding the overlay on macOS:** the overlay's opacity goes to 0 for the capture, plus 50 ms for the window server to redraw. Windows uses content protection instead.
- **Point timing:** a `[POINT]` tag belongs to the sentence it follows, or the sentence it sits inside. The buddy flies there when that sentence's audio starts. If the sentence is already playing when the tag finishes streaming, it flies at once.
- **Varying text goes in the user message:** the screenshot size and pointer position are in the user message, not the system prompt, so the system prompt stays byte-identical for caching.
- **PNG by default, for now:** PNG is 5 times larger than JPEG 80 (640 KB vs 130 KB at 1280×720), which costs upload time. The pointing test measures both; if JPEG is as accurate, switch `config.screen.format` to `jpeg` (planned for M5).

## M3 choices

- **Input library:** `@jitsi/robotjs` 0.6.24 (prebuilt N-API binaries for macOS arm64/x64 and Windows), behind `InputDriver`. Checked inside Electron on this Mac: it loads, and its cursor position matches Electron's exactly, so both use the same logical points. robotjs scrolls left for positive x on every OS, so the driver flips x.
- **Model and thinking:** Sonnet 5.5 at effort `low` with `thinking: {type: "between_tools"}` (no extended thinking; its short progress notes come back as thinking blocks with text, and we speak them). Fast mode: Haiku 5.5 with thinking off. Effort is to be measured in M5.
- **No screenshot pruning (differs from the spec's "keep the last 3"):** on Sonnet 5.5 and Haiku 5.5 any edit to earlier turns invalidates the thinking blocks after it and the prompt cache, so the history is append-only. Instead a task holds up to 80 screenshots (about 96k tokens at 1280×720, mostly cached), then ends and asks to start again. A 40-step run uses far fewer.
- **Caching:** one breakpoint on the system prompt (it covers the toolset), plus one on the last block of each of the latest three user messages, moving forward each turn.
- **Screenshot after each batch:** if a batch of actions changed the screen and did not end with a screenshot, a fresh screenshot (after 300 ms) is attached to the last result, so Claude sees the outcome without spending a turn on it. All screenshots come from the task's own display.
- **zoom:** recaptures the display at full resolution, crops the region and scales it to fit 1280×720.
- **Confirmations before M4:** the prompt tells Claude to stop and ask "Shall I go ahead?" (ending its turn) before sending, deleting, paying and the other risky steps. Your "yes" continues the task. M4 adds the `request_confirmation` tool and the risky-word check.
- **Takeover:** while the agent acts, the cursor is polled every 100 ms; moving it more than 12 points from where the agent left it, or pressing any key other than the hotkey keys and Escape, pauses the task at once and cuts the current action short. Input during an action, or within 300 ms after it, is treated as the agent's own.
- **Barge-in:** pressing the hotkey while it acts lets the current action finish, skips the rest of that batch (each skipped action is answered with an error saying the user paused), and sends your words as a new message. A request Claude had not answered yet is sent again with your words, so nothing is lost.
- **Stop button:** bottom centre of the screen. The overlay takes clicks only while your own mouse is over the button and the agent is not moving it, so the agent's clicks always pass through. After a takeover the button stays (grey, "Stop task") until you continue or stop.
- **Speech while acting:** each burst of narration gets its own TTS stream, played in order, so long silences between steps never time out a socket.
- **Refusal fallbacks:** not enabled. `between_tools` is accepted only by Sonnet 5.5, so a fallback model would reject the same request; refusals are reported by voice instead.

## M4 choices

- **`request_confirmation` tool:** a custom tool declared next to the computer toolset from the first request, so the tool list never changes in a task (that would break the cache). `strict: true`, one `summary` field. Its result tells Claude whether you approved and quotes your words. The rest of a batch after it waits for your answer and runs on a yes; on a no each later action gets `Not executed: the user did not approve an earlier step in this turn.`
- **Backup check (SafetyGate):** runs before every click, Return key and `type`. It reads the label under the click target from the latest screenshot with macOS Vision (via `osascript -l JavaScript`, image over stdin, never on disk); about 100 to 200 ms per click. If it can't read the screen, it falls back to the risky words in Claude's own narration for that turn. A gate question pauses the batch at that action; a yes runs it and carries on.
- **Chromium's TextDetector was tried first:** it is not built into Electron 45, so we use Vision directly.
- **One yes, not two:** a yes to Claude's question also lets the next risky action through (within the next two Claude turns), so you are not asked again for the Send click it just asked about.
- **Password rule backup:** `type` is blocked when the clicked field's label (inside it, left of it on the same row, or just above it) says Password, PIN, Card number, CVV, Verification code and similar, or when the text passes the Luhn check as a card number. The error tells Claude to ask you.
- **Approving:** only a clear yes approves; anything else declines and goes to Claude as your words. Enter approves for 2 minutes after the question.
- **Action log:** `<userData>/logs/actions.jsonl` plus the last 500 entries in memory for the panel's Action log section (refreshed every 2 s while open). Text only.

## M5 choices

- **Keep-alive:** the Anthropic SDK now uses an `undici` `Agent` with a 60 s keep-alive (`undici` pinned to 7.30.4, the version inside Electron 45's Node). Measured with unauthenticated requests: before, every request after more than 4 s idle opened a new connection; after, the connection was reused after 30 s idle. `warm()` re-runs if the connection has been idle 20 s.
- **Guide thinking off by default:** `disabled` on Haiku 5.5, `between_tools` on Sonnet 5.5 (it rejects `disabled`), and left unset on Opus or Fable models (they cannot turn it off). `llm.thinking: 'adaptive'` brings it back. The speed test reports pointing error for both, so this can be reversed on evidence.
- **PNG stays the default for now:** JPEG is a fifth of the size (162 KB versus 776 KB as sent), but the spec asks for "no accuracy loss", which only the speed or pointing test with your key can show. A menu toggle switches it at once.
- **Speed test, not a benchmark harness:** one menu item measures each stage separately (TLS connects, encoding, Deepgram with macOS-voice audio streamed in real time, Claude Guide and Do cells, ElevenLabs cold and warm) and adds the stages up against the budget. The stages run one at a time so they don't slow each other down.
- **ElevenLabs `auto_mode` not used:** we already send whole sentences with `flush: true`, which starts generation at once; `auto_mode` addresses partial-text chunking we don't do.
- **Not done, possible next steps:** uploading the screenshot through the Files API on key-down would take the upload off the critical path, but keeps a copy on Anthropic's servers until deleted, so it waits for your call. Deepgram's slow connection could be hidden by holding one open between questions, but its idle timeout and billing for open connections aren't documented, so it stays opened on key-down.

## M6 choices

- **Saved settings in `settings.json`** (app data folder), validated field by field on load and on every change from the panel. Unknown or bad values are ignored, so a broken file just means defaults. Keys stay in `safeStorage`, never in this file.
- **Hands-free is half duplex.** While the buddy's voice plays, and for 0.4 s after, the mic stream to Deepgram is replaced with silence of the same length (keeping Flux's timing). Echo cancellation in Chromium helps but isn't enough with speakers, and a buddy that answers itself is worse than one you interrupt with a key. Barge-in in hands-free is the hotkey or Escape twice.
- **Hands-free uses one long Deepgram Flux connection** with Flux's own turn detection (`eot_threshold` 0.75, `eot_timeout_ms` 3000; a little more patient than the defaults so pauses mid-sentence don't end the turn). It turns itself off after 10 quiet minutes and after 3 failed reconnects, because everything near the mic is streamed while it's on.
- **History is memory only**, per the spec's privacy section, and capped at 100 entries. Clearing it also clears the conversation Claude is sent.
- **Mute** is a silent voice that paces captions at about 160 ms a word, so pointing and the turn's end work unchanged.
- **Push-to-talk presets** instead of free key recording: two held modifiers keep the "hold, talk, release" detection simple and avoid stealing ordinary shortcuts.
- **Windows coordinates:** robotjs works in physical pixels on Windows (Electron is per-monitor DPI aware), so the driver converts with `screen.dipToScreenPoint` / `screenToDipPoint`. macOS needs no conversion.
- **Windows voice:** System.Speech (SAPI) through PowerShell, with the script passed as `-EncodedCommand` and the text on stdin, so nothing you or Claude says is ever parsed as PowerShell.
- **Windows text reading:** Windows.Media.Ocr in one long-running PowerShell process (starting PowerShell per check would blow the 1.5 s budget). Images go over stdin as base64, one per line. After 3 failures it gives up and the gate falls back to Claude's words.
- **Packaging with electron-builder 26.18.** `npmRebuild: false` because both native libraries ship N-API prebuilds for every OS, which is also why a Windows build works from a Mac. The Mac build is ad-hoc signed (`identity: "-"`, hardened runtime off): fine for this Mac, but sharing it needs a Developer ID and notarization. The NSIS installer tool is Intel-only, so from an Apple Silicon Mac without Rosetta we build a Windows zip; the installer is built on Windows.
- **Not done:** an app icon (the default Electron icon is used), auto-update, and multi-monitor capture (done in M8).

## M7 choices: free voice on this computer

- **sherpa-onnx 2.0.4** (`sherpa-onnx-node`) runs both models on the CPU, in the main process, through ONNX Runtime 1.28. It ships prebuilt for macOS (arm64, x64) and Windows (x64, arm64), so nothing is compiled. Electron forbids external buffers, so every call that returns audio passes `enableExternalBuffer: false`.
- **Listening: NVIDIA Parakeet TDT 0.6B v2, int8** (482 MB download). Measured on the dev Mac in Electron: loads in about 1 s; transcribes a 2 s question in 50 to 100 ms and a 7 s one in 150 to 200 ms after you let go, well inside the 300 ms target. It isn't a streaming model, so the live caption is a re-transcription of everything so far, once a second. Without trailing silence it sometimes dropped the last word ("What is 12 times?"), so 0.3 s of silence is added before the final pass. v3 (multilingual) is the same size; v2 is English-only and was picked for accuracy in English.
- **Hands-free with Parakeet: Silero VAD** (0.6 MB) finds where speech starts and ends: 0.5 probability, 0.7 s of quiet ends a turn, 0.25 s minimum speech, plus 0.3 s of audio from before speech was detected so the first word isn't clipped. With Parakeet, hands-free sends nothing anywhere, so its privacy note in the panel now depends on the provider.
- **Voice: Kokoro 82M v1.0, full precision** (350 MB download), 4 threads, voice Heart (`af_heart`) by default, 28 English voices in Settings. The int8 build is smaller (132 MB) but was twice as slow on Apple silicon (1.0 s against 0.5 s for a 2.5 s sentence); CoreML hung; Piper produced no audio under sherpa-onnx 2.x. Kokoro makes a sentence in one go (no audio until the sentence is done), so a long first sentence is split at its first comma, colon or semicolon to start talking sooner. Measured first audio: 0.25 to 0.56 s.
- **Kokoro text preparation.** sherpa-onnx 2.x dropped espeak-ng, so Kokoro reads pronunciations only from its word lists and silently skips anything else: "Twelve times nine is 108" came out without "108", "Opening Gmail now" without "Gmail". Before each sentence, numbers become words (money, times, ordinals, fractions, percentages, decimals), and a word not in the list is split at capitals ("TextEdit"), split into the fewest known words ("Deepgram" to "deep gram", "Gmail" to "g mail"), or spelled out; short capitals (API, URL) are spelled. Checked by speaking test sentences with Kokoro and transcribing them back with Parakeet: all came back right. Captions still show Claude's original text.
- **Stopping Kokoro** mid-sentence: the audio stops at once (playback is cut and later audio is dropped), but sherpa-onnx can't cancel a sentence it is making, so the engine stays busy for up to about a second afterwards. In practice you are still talking then.
- **"Auto" prefers the free models** once they're downloaded, for both listening and voice; Deepgram and ElevenLabs stay selectable. Only Claude is online then.
- **Models are downloaded only when you click Download** in Settings, from the sherpa-onnx GitHub releases, each checked against the SHA-256 GitHub publishes before it's unpacked (with the system `tar`, which Windows 10 and later also have). A damaged or changed file is deleted and nothing is installed. They live in `models/` in the app's data folder (about 1 GB unpacked) and **Remove** deletes them.
- **Memory:** about 0.7 GB for Parakeet and 0.4 GB for Kokoro while the app runs. Each loads only when it's the chosen provider.
- **Packaging:** sherpa-onnx's native files stay outside the app archive (`asarUnpack`), and each build carries only its own system's copy. npm installs only this computer's copy, so `npm run dist:win-zip` first runs `scripts/fetch-win-natives.mjs` to fetch the Windows x64 one (same version). The Mac `.dmg` is now Apple silicon only, for the same reason.
- **Licences:** Parakeet weights CC BY 4.0 (credit NVIDIA if you share the app), Kokoro Apache 2.0, sherpa-onnx Apache 2.0 (checked in the downloaded files). Silero VAD is MIT according to its project; not checked in the download.
- **Not measured:** speed on the Windows laptop. Kokoro on a slower CPU may push key release to first sound past 1.3 s; the speed test now times Parakeet and Kokoro, so run it there.

## M8 choices: multi-monitor

- **Screens are numbered for Claude left to right, then top to bottom** (screen 1 is the left-most), and each gets a position ("on the left", "top right") worked out from the display bounds. Numbers stay the same between questions while the screens don't change.
- **Guide mode sees every screen** by default: one `desktopCapturer` call returns all of them (Electron fits each into the size asked for and keeps its shape; checked), each scaled to at most 1280 px on the long edge. They go to Claude as separate images, each after a "Screen N (WxH):" label, with a line per screen saying where it is and which has the pointer. Point tags name the screen (`[POINT:x,y:label:screen2]`) and each point is mapped with its own screen's geometry; a tag without a screen goes on the pointer's screen. At most 3 screens are sent (config `screen.maxScreens`), always including the pointer's.
- **Cost:** each extra screen is about 1,300 more input tokens and a little more time to Claude's first word. Settings > **Screens Claude sees** > "Only the one with the pointer" turns it off. With one screen nothing changes: the message to Claude is exactly what it was.
- **Do mode works on one screen at a time.** The computer-use docs say nothing about several displays (they reject `display_number`), but allow custom tools next to the toolset, so Do mode gets a `switch_display(screen)` tool when there's more than one screen. It starts on the pointer's screen; switching returns a screenshot of the new screen, and from then on coordinates are in that screen's screenshot (the result says its size). The tool is added for the whole task or not at all, so the tool list never changes mid-task (prompt caching). Words you say mid-task go in with the screenshot of the screen the agent is on.
- **Overlay:** still one window. While Do mode is in control it stays on the agent's screen (border and Stop button included), even before the agent moves the mouse there; otherwise it follows the pointer, and pointing at another screen moves it there as before.
- **Input:** robotjs takes signed coordinates, so screens left of or above the main one work: macOS posts events in global points; on Windows it maps onto the whole virtual desktop. robotjs reads the Windows desktop size once, so plugging in a screen while the app runs may need a restart.
- **Not tested on real hardware:** the dev Mac has one screen. Unit tests cover numbering, prompts, point mapping and `switch_display` with two fake screens; the real capture code was checked on one screen.
