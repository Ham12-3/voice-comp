# M0 acceptance checklist

Run the app with `npm run dev`. On macOS, the tray icon (a ring with a dot) appears in the menu bar. Turn on **Show overlay border (debug)** in the tray menu for these tests, so you can see the overlay's edges.

## 1. Overlay shows on all Spaces

- [ ] With the debug border on, the pink dashed border covers the whole display the cursor is on, including the menu bar.
- [ ] The blue buddy dot follows a little behind and to the right of the cursor.
- [ ] Switch Spaces with Ctrl+← / Ctrl+→. The border and buddy are on every Space.
- [ ] Put an app in full screen (green button). The border and buddy show over it.
- [ ] Open Mission Control. The overlay does not show up as a window in it.
- [ ] With 2 displays: move the cursor to the other display. The overlay moves with it.

## 2. Clicks pass through

- [ ] With the border on, click, drag, scroll and right-click in apps under the overlay. Everything works as if it weren't there.
- [ ] Type in a text field under the overlay. The overlay never takes focus.
- [ ] Cmd+Tab (Windows: Alt+Tab) does not list the overlay.

## 3. Permissions screen shows granted / missing correctly

The panel opens on start when anything is missing. Open it any time with **Permissions…** in the tray menu.

To start from "missing", reset the grants for the dev app (bundle id `com.github.Electron`) in Terminal:

```bash
tccutil reset Microphone com.github.Electron
```

```bash
tccutil reset ScreenCapture com.github.Electron
```

```bash
tccutil reset Accessibility com.github.Electron
```

- [ ] All three rows show **Missing** (or **Denied**) with an **Allow** or **Open Settings** button.
- [ ] Microphone → **Allow** shows the macOS prompt. Allow it: the row turns **Granted** within 2 s.
- [ ] Accessibility → **Allow** shows the macOS prompt that leads to System Settings. Turn the switch on: the row turns **Granted** within 2 s.
- [ ] Screen Recording → **Allow** shows the prompt or System Settings. Turn the switch on. The panel shows **Restart Voice Buddy**. After restarting, the row shows **Granted**.
- [ ] Turn a switch off in System Settings. The row goes back to **Missing** or **Denied** on the next check, or when you click **Re-check**.
- [ ] When all three are granted, the footer says "All set".

## Automated

- [ ] `npm run typecheck` passes.
- [ ] `npm test` passes (permission mapping, panel view logic, buddy follow maths).

## Known limits (by design for M0)

- In development, macOS gives the permissions to "Electron", not "Voice Buddy". A signed build fixes that later.
- Electron can't read Input Monitoring status. M1 adds a "press the hotkey to test" row instead.
- The overlay is not hidden from screenshots on macOS yet. M2 hides it for the moment each screenshot is taken. On Windows, content protection already hides it.
