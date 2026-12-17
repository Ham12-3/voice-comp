# M8 acceptance: multi-monitor

Voice Buddy now works with more than one screen.

## What's new

- **Guide mode sees all your screens** (up to 3). Ask "where's the save button?" and the buddy can fly to it on any screen. Claude is told which screen is where ("on the left", "top right") and which one has the pointer, so "on my right screen" works.
- **Do mode works on one screen at a time.** It starts on the screen with your pointer and can move to another when the task needs it ("open Notes on my left screen"). The blue border and Stop button stay on the screen it's working on.
- **Settings > Screens Claude sees:** All screens (default) or Only the one with the pointer. Each extra screen adds about 1,300 tokens per question, which is a little slower and costs a little more.
- **One screen:** nothing changes.

## Tests (need two screens)

The dev Mac has one screen, so none of these have been run yet. Plug in a second screen (or use AirPlay/Sidecar to an iPad) and restart Voice Buddy.

| # | Do this | Pass when |
|---|---|---|
| 1 | Put Finder on one screen and Safari on the other. With the pointer on the Finder screen, ask "Where is the Safari address bar?" | The buddy flies to the other screen and lands on the address bar. |
| 2 | Ask "What's on my other screen?" | It describes the other screen, and says which side it's on. |
| 3 | Ask "Where is the Apple menu?" with the pointer on the second screen. | It points at the screen that has the menu bar you mean, or asks which. |
| 4 | Settings > Screens Claude sees > Only the one with the pointer. Repeat test 1. | It says it can't see Safari (only the pointer's screen is sent). Switch back to All screens. |
| 5 | With the pointer on screen 1, say "Open TextEdit on my other screen and type hello." | The border and Stop button move to the other screen, and TextEdit gets the text there. (Opening an app puts it where macOS decides; Claude may need to drag the window over.) |
| 6 | While test 5 runs, move your mouse. | It pauses, as on one screen. |
| 7 | Arrange a screen to the left of or above the main one (System Settings > Displays > Arrange), then point at and click something on it in Do mode. | Clicks land on the right spot (negative coordinates work). |
| 8 | Windows laptop with an external monitor at a different scaling (for example 150% and 100%). Repeat tests 1 and 5. | Points and clicks land correctly on both screens. |
