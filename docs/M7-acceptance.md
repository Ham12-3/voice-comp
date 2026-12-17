# M7 acceptance: free voice on this computer

Not in the original spec: replace the paid speech services with free models that run on your computer. NVIDIA Parakeet listens instead of Deepgram and Kokoro speaks instead of ElevenLabs. Claude is still the brain and still online. Deepgram and ElevenLabs remain available in Settings.

## What's new

- **Settings > Free voice on this computer:** **Download** fetches about 830 MB once (Parakeet 482 MB, Kokoro 350 MB, Silero VAD 0.6 MB), checks each file, and unpacks it into the app's data folder. **Cancel** stops it, **Remove** deletes the models.
- **Listening:** Auto (Parakeet if downloaded, else Deepgram), Parakeet or Deepgram. The label under it says which is in use now.
- **Voice:** the 28 English Kokoro voices appear as "Free: …" once downloaded, next to ElevenLabs and the built-in voices. Auto uses Kokoro if downloaded.
- **Hands-free with Parakeet** works without a Deepgram key and sends nothing anywhere.
- **Speed test** now times Parakeet and Kokoro, and adds up the stages you actually use.

## Measured on this Mac (in Electron, before your tests)

| Stage | Target | Free models | Paid (from M5) |
|---|---|---|---|
| Key release to final transcript | 300 ms | 50 to 200 ms (Parakeet) | about 250 ms (Deepgram) |
| First sentence to first audio | 250 ms | 250 to 560 ms (Kokoro) | about 200 ms (ElevenLabs) |
| Model loading at app start | | about 1 s each, in the background | |

So the free voice is a little slower to start talking than ElevenLabs, and listening is a little faster than Deepgram. Key release to first sound should land around 1.1 to 1.3 s on this Mac, depending on Claude.

## Tests on this Mac

The models are already installed on this Mac (I moved the copies I'd verified into the app's data folder), so tests 2 to 7 work now.

| # | Do this | Pass when |
|---|---|---|
| 1 | Settings > Free voice on this computer. | It says Installed (833 MB). Listening says "now: Parakeet, free" and Voice says "now: Kokoro, free". |
| 2 | Hold Control + Option, ask "What is 12 times 9?", let go. | The caption shows your words while you talk, and it says "108" out loud (the number is spoken, not skipped). |
| 3 | Ask "How do I open Gmail in Safari?" | "Gmail" and "Safari" are both spoken. |
| 4 | Press the hotkey while it's talking. | It stops within about 100 ms, as before. |
| 5 | Pick a few voices under Voice (for example Free: George, Free: Bella), ask a question each time. | The voice changes. |
| 6 | Turn on hands-free with no Deepgram key, ask a question, wait. | It answers when you stop talking, and doesn't answer itself. |
| 7 | Run menu bar > Developer > Run speed test… | The Parakeet and Kokoro lines have numbers, and the estimate uses them. |
| 8 | Settings > Listening: Deepgram, Voice: an ElevenLabs voice (needs those keys). Ask a question. Switch back to Auto. | The paid services work as before, and Auto goes back to the free ones. |
| 9 | Disconnect from the internet and ask "What is 12 times 9?" | The caption still shows your words (listening works offline). Claude can't answer, so the buddy shows an error. |
| 10 | Remove, then Download again (optional, about 830 MB). | The progress bar runs, then it says Installed and works as in test 2. |

## On Windows

The Windows zip now includes the Windows copy of sherpa-onnx. Download the models in Settings there (they're per computer), then repeat tests 2, 3 and 7. Windows speed hasn't been measured.
