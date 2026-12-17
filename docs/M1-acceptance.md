# M1 acceptance: voice loop (no screen yet)

From the spec: hold the hotkey, talk, release, and Claude answers out loud with streaming speech. Barge-in works.

## Setup (once)

1. Run the app: `npm run dev`.
2. In the Voice Buddy window, click **Allow** for **Microphone** and **Accessibility**.
   - After granting Accessibility, the **Push to talk** row changes from *Waiting* to *Not tested* within about 2 seconds. No restart is needed.
3. Under **API keys**, paste a key for each service and click **Save**:
   - **Deepgram**: needed for speech-to-text.
   - **Claude**: from the Claude Console. In development you can skip it if you signed in with `ant auth login`.
   - **ElevenLabs**: optional. Without it the buddy uses the macOS voice (`say`), which is slower to start.

Keys are encrypted with macOS Keychain (Electron `safeStorage`) and saved to `~/Library/Application Support/voice-comp/secrets.json`. They are never sent to the windows, only to each service.

## Tests

| # | Do this | Pass when |
|---|---|---|
| 1 | Hold **Control + Option**. | The **Push to talk** row says *Pressed*. The buddy turns red, shows *Listening…*, and its ring grows when you talk. |
| 2 | Keep holding and say "What is 12 times 9?", then release. | The caption shows your words while you talk. After release the buddy turns purple (thinking), then speaks an answer that says 108. |
| 3 | Open `~/Library/Application Support/voice-comp/logs/timings.jsonl`. | The last line has `"outcome":"ok"` and `releaseToFirstSound` **under 1500** (ms). |
| 4 | Ask something with a long answer ("Tell me about the history of Rome"). While it talks, press **Control + Option** again. | Audio stops at once, and the buddy is listening again. The timing line for the interrupted turn has `bargeInToStop` **under 100**. |
| 5 | While it talks, press **Escape** twice quickly. | Audio stops and the caption says *Stopped.* |
| 6 | Tap **Control + Option** very briefly. | Nothing happens (a tap under 150 ms is ignored). |
| 7 | Hold **Control + Option** and press another key (for example T). | Listening is cancelled, so app shortcuts that use Control + Option still work. |
| 8 | Ask "What did I just ask you?" | It remembers the previous question (the last 10 exchanges are kept). |
| 9 | Remove the Deepgram key and hold the hotkey. | The buddy shows an amber note saying a Deepgram key is needed, and nothing hangs. |

## Notes

- `bargeInToStop` measures the time to cancel everything and send the stop to the overlay. Speakers add a few milliseconds of hardware delay on top.
- Each line in `timings.jsonl` breaks the wait into stages: `releaseToFinalTranscript`, `transcriptToFirstToken`, `firstTokenToFirstSentence`, `firstSentenceToFirstAudio` and `releaseToFirstSound`.
- In development, macOS shows these permissions under **Electron** in System Settings.
