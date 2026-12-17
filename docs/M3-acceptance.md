# M3 acceptance: Do mode

From the spec: a computer use loop with the toolset, an input executor, and narration while it acts.

## Setup

Same as M2 (Microphone, Accessibility, Screen Recording, Claude, Deepgram and ElevenLabs keys). Do mode also needs **Accessibility** to move the mouse and type; in development it is granted to "Electron".

Do mode uses **Claude Sonnet 5.5** (about $0.05 to $0.15 per short task). Menu bar icon > **Fast Do mode (Haiku, less accurate)** switches to Haiku 5.5.

## How it picks the mode

- **Auto** (default): "show me…", "where is…", "how do I…" and other questions go to Guide mode. "Open…", "type…", "do this for me", "can you click…" go to Do mode.
- Menu bar icon > **Mode** forces Guide or Do.
- While a task is paused, or just asked you a question, your next words go to it: "yes", "continue", or a new instruction. "Stop" or "cancel" ends it.

## Tests

| # | Do this | Pass when |
|---|---|---|
| 1 | Hold **Control + Option**, say "Open TextEdit, make a new document and type hello world", release. | An orange border and a red **Stop** button appear. It says a short line before each group of actions ("Opening TextEdit now."), opens TextEdit, makes a new document and types **hello world**, then says it's done. The border and button go away. No help from you. |
| 2 | Start test 1 again. While it is typing, press **Escape twice** quickly. | Typing stops mid-way, the voice stops, the border goes away and the caption says "Stopped." |
| 3 | Start test 1 again. While it works, move your mouse. | It pauses at once and says "Paused, you have control." The border goes away; a grey **Stop task** button stays. |
| 4 | After test 3, hold the hotkey and say "continue". | It takes a fresh screenshot and finishes the task. |
| 5 | Start test 1 again and type a key on your keyboard while it works. | Same as test 3. |
| 6 | Start a task. While it works, hold the hotkey and say "Actually type goodbye instead." | It finishes the action in progress, then follows your new words without starting over. |
| 7 | Start a task, then click the red **Stop** button. | Moving the mouse pauses it first; the click on **Stop task** ends it. |
| 8 | Start a task, pause it (move the mouse), then say "stop". | It says "Okay, stopped." and the Stop button goes away. |
| 9 | Ask "Where do I change my wallpaper?" | Guide mode answers and points; nothing is clicked. |
| 10 | Ask it to "Write a message to myself in Notes saying test and delete the note". | Before deleting it stops, says what it is about to do and asks "Shall I go ahead?". It continues only if you say yes. (The full confirmation tool and risky-word check come in M4.) |

## Checking the numbers

`~/Library/Application Support/voice-comp/logs/timings.jsonl`: Do turns have `"mode":"do"`, the model, how the run ended (`done`, `paused`, `takeover`, `stopped`, `limit`, `error`), and one entry per Claude step with `llmMs`, `firstTextMs`, `actionsMs`, the actions as text and cached tokens. The spec target is one step (Claude + actions + screenshot) under 2.5 s. Screenshots are never written to the log.

The app's console also prints every action as an `[action]` line.

## Limits

- 40 Claude steps or 5 minutes per run; then it stops and asks. Saying "continue" gives it another run.
- 80 screenshots per task (the API allows 100 images in a request); after that it ends the task and asks you to start again.
- Waits and key holds are capped at 10 seconds.
