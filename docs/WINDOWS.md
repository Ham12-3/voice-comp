# Running Voice Buddy on Windows 11

Two ways in. The zip is quickest; building on the laptop gives you an installer and lets you change the code there.

## Option A: the zip built on the Mac

1. On the Mac, run `npm run dist:win-zip`. It makes `dist/Voice Buddy-0.0.1-win.zip` (about 170 MB).
2. Copy the zip to the laptop (USB stick, AirDrop to a phone, a shared folder) and unzip it anywhere, for example `Documents\Voice Buddy`.
3. Run `Voice Buddy.exe`. The app isn't code-signed, so Windows SmartScreen says "Windows protected your PC": click **More info**, then **Run anyway**.

## Option B: build on the laptop

1. Install Node.js 24 LTS from nodejs.org (the Windows Installer, x64).
2. Copy the project folder to the laptop **without** `node_modules`, `out` and `dist` (or clone it if you put it on GitHub).
3. In PowerShell, inside the folder:

```powershell
npm ci
```

```powershell
npm run dev
```

To make an installer instead (`dist\Voice Buddy Setup 0.0.1.exe`):

```powershell
npm run dist:win
```

No compiler is needed: the mouse, keyboard and hotkey libraries ship ready-made Windows builds.

## First run

- **Microphone:** Settings > Privacy & security > Microphone. Turn on "Microphone access" and "Let desktop apps access your microphone".
- **API keys:** enter them in the app's window. On Windows they're encrypted with your Windows account (DPAPI). Keys on the Mac don't carry over.
- Screen Recording and Accessibility don't exist on Windows, so those rows say "Not needed".
- **Push to talk:** hold **Ctrl + Alt**. On keyboards where AltGr types characters (many European layouts), AltGr counts as Ctrl + Alt; if that gets in the way, pick Ctrl + Shift in Settings.

## Things to know

- **Admin windows:** Windows doesn't let a normal app see keys or control the mouse in windows that run as administrator (Task Manager, installers, some settings pages). Push to talk, Escape twice and Do mode don't work while such a window is in front. Running Voice Buddy as administrator lifts this, but isn't recommended.
- **Display scaling:** clicks are converted from Windows' scaled coordinates to real pixels, so 125%, 150% and 200% should all land correctly. Test 11 in [M6-acceptance.md](M6-acceptance.md) checks this. Mixed scaling across two monitors is untested.
- **Free voice:** in Settings, click **Download** under **Free voice on this computer** (about 830 MB, once). Then Parakeet listens and Kokoro speaks on the laptop, with no Deepgram or ElevenLabs key. Its speed on the laptop hasn't been measured; run menu bar > Developer > Run speed test… to see.
- **Built-in voice:** without the free voice or an ElevenLabs key it uses the Windows voice (Settings > Time & language > Speech lists them). It takes about a second to start each answer, slower than ElevenLabs.
- **Safety check text reading** uses Windows' own OCR, which needs an OCR-capable language installed (English is by default). If it's missing, the safety check relies on Claude's own description of the click instead.
- **The overlay** is hidden from screenshots with Windows' capture protection, so Claude never sees the buddy.
