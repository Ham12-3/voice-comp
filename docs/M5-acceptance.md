# M5 acceptance: Speed pass

From the spec: apply the section 10 tricks, compare PNG with JPEG and Haiku with Sonnet in Do mode, and either hit the latency targets or show the numbers and what is blocking them.

| Stage | Target |
|---|---|
| Key release to final transcript | under 300 ms |
| Transcript to first Claude token | under 700 ms |
| First sentence to first audio | under 250 ms |
| **Key release to first sound** | **under 1.3 s** |
| One Do mode step (screenshot, Claude, action) | under 2.5 s |

## What changed for speed

- **The Claude connection stays warm.** Node's `fetch` dropped an idle connection after 4 s, so the connection warmed on key-down was gone if you talked longer than that. It now stays open for 60 s (measured: reused after 30 s idle).
- **Guide mode thinking is off by default** (`llm.thinking: 'off'`): Haiku 5.5 starts answering without a thinking pause. The speed test measures both and checks that pointing does not get worse.
- **Smaller screenshots on demand:** menu bar icon > **Smaller screenshots (JPEG, faster upload)**. On this Mac a 1280x720 screenshot is 776 KB as PNG and 162 KB as JPEG (as sent, base64), about half a second less upload per question at 10 Mbit/s.
- Already in place from M1 to M4: screenshot on key-down, speech and voice connections opened on key-down, prompt caching, 1280 px screenshots, streaming everywhere, speaking the first sentence while the rest generates, and batching obvious Do actions.

## Tests

| # | Do this | Pass when |
|---|---|---|
| 1 | Ask 5 or more questions as usual, then open menu bar icon > **Developer > Speed (last 20)…** | The Speed table lists each question with its stages, colour-coded against the targets, and a median row. |
| 2 | Menu bar icon > **Developer > Run speed test…** and confirm. | After about a minute a report shows each stage: network, screenshot sizes, Deepgram, Claude in Guide mode (Haiku with thinking on and off, PNG and JPEG, Sonnet) with pointing error, a Do mode step (Sonnet PNG and JPEG, Haiku) with click error, and ElevenLabs cold and warm. It ends with "Against the budget" and lists anything over budget. |
| 3 | Compare the report's Guide and Do lines. | JPEG is faster than PNG. If its pointing and click errors are no worse, turn on **Smaller screenshots** (or tell me and I'll make it the default). |
| 4 | Read "Key release to first sound" in the report and the Speed table's median **Total**. | Under 1.3 s, or the report's "Over budget" list says which stage is the blocker. |

## Measured on this Mac without keys

| What | Result |
|---|---|
| New secure connection: Anthropic / ElevenLabs / Deepgram | 21 ms / 34 ms / 294 ms |
| Screenshot capture at 1280x720 | 42 ms |
| PNG / JPEG 80 size as sent | 776 KB / 162 KB |
| macOS voice, sentence to first audio | 517 ms (offline fallback only; over budget) |
| Claude connection reuse after idle, before / after the fix | lost after 4 s / kept after 30 s |

## Notes

- The speed test costs roughly 5 to 10 cents and asks first. Test speech is made with the macOS voice; nothing is recorded. Results go to `~/Library/Application Support/voice-comp/logs/speed-tests.jsonl`.
- Deepgram's connection is slow to open from here (about 0.3 s), but it opens on key-down, so it only shows when you talk for less than about half a second.
