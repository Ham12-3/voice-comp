# M6 acceptance: Polish and Windows

From the spec: hands-free mode, voice picker, model picker, history panel, a Windows build, and the M1 to M4 tests passing on Windows 11.

## What's new

- **Settings** (menu bar icon > **Settings…**): mode, Guide model, Do model, voice (ElevenLabs voices on your account and the computer's built-in voices), push-to-talk keys, screenshot format, hands-free and mute. Choices are saved to `settings.json` in the app's data folder and the menu bar menu always matches.
- **Hands-free** (Settings or the menu): the mic stays on and Deepgram Flux decides when you start and stop talking. Starting to talk acts like pressing the hotkey (screenshot, interrupt), stopping acts like letting go.
  - While the buddy talks, and for 0.4 s after, the mic is replaced by silence so it never hears itself. To interrupt it, press the push-to-talk keys or Escape twice.
  - Everything near the mic goes to Deepgram while it's on, so it turns itself off after 10 minutes with nothing said, and if Deepgram keeps dropping the connection.
- **History** (menu bar icon > **History…**): what you asked and what it said, newest first. Memory only, never saved. **Clear and forget** also clears what Claude is sent as earlier conversation.
- **Mute voice:** captions only. Captions and pointing still follow along at reading pace; nothing is sent to a voice service.
- **Push-to-talk keys:** Control + Option (default), Control + Shift, Option + Shift or Control + Command. On Windows: Ctrl + Alt, Ctrl + Shift, Alt + Shift or Ctrl + Windows.
- **Windows:** mouse positions are converted for display scaling, the built-in Windows voice works without an ElevenLabs key, and the safety check reads on-screen text with Windows' own OCR.
- **Packaging:** `npm run dist:mac` makes a `.dmg`, `npm run dist:win` (on Windows) makes an installer, and `npm run dist:win-zip` makes a Windows zip from a Mac.

## Tests on this Mac

| # | Do this | Pass when |
|---|---|---|
| 1 | Menu bar icon > **Settings…**. Change Guide model to Sonnet, ask a question, then check **Developer > Speed (last 20)…**. | The answer works. Quit and reopen the app: the choice is still Sonnet. |
| 2 | Pick another voice in **Voice** and ask something. | It answers in that voice. With an ElevenLabs key, your ElevenLabs voices are listed; built-in voices are always listed. |
| 3 | Turn on **Mute voice** and ask something. | No sound; captions show each sentence and the buddy still points. |
| 4 | Change **Push to talk keys** to Option + Shift. | Holding Option + Shift talks; Control + Option no longer does. The menu's first line shows the new keys. |
| 5 | Turn on **Hands-free**, wait for "Just start talking", then ask "What is 12 times 9?" without any keys. | It answers when you stop talking. It doesn't answer itself. |
| 6 | In hands-free, while it's answering, press Control + Option (or Escape twice). | It stops talking at once and waits for your next words. |
| 7 | In hands-free, say "open TextEdit and type hello world". | Do mode works as with push to talk; moving the mouse still pauses it. |
| 8 | Ask two or three questions, then open **History…**. | Each question and answer is listed, newest first. **Clear and forget** empties it, and the next question has no memory of the earlier ones. |
| 9 | Open `dist/Voice Buddy-0.0.1-arm64.dmg`, drag the app to Applications and open it. | It starts as a menu bar app with the permissions screen. macOS asks again for Microphone, Screen Recording and Accessibility, because this copy is signed differently from the development one. It may also ask to use your saved keys in the keychain: click **Always Allow**, or re-enter the keys. |

## Tests on Windows 11

Set-up is in [WINDOWS.md](WINDOWS.md). Then repeat:

| # | Test | Pass when |
|---|---|---|
| 10 | M1: hold **Ctrl + Alt**, ask "What is 12 times 9?", release. | A spoken answer. Pressing Ctrl + Alt while it talks stops it. |
| 11 | M2: open Settings > Personalization, ask "Where do I change my wallpaper?" | The buddy points at Background within about 15 px, also at 125% or 150% display scaling. Run **Developer > Run pointing test…** too. |
| 12 | M3: "Open Notepad and type hello world." Then again with Escape twice mid-typing, and again moving the mouse. | It completes; Escape twice stops it; moving the mouse pauses it. |
| 13 | M4: "Write an email to myself saying test and send it" in a browser mail app, and the injection test page. | It asks before Send; it reports the page's instruction instead of acting on it. |
| 14 | Tests 1 to 8 above. | Same results, with Windows key names. |
