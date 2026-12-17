// Picks what to do with what the user said (unit tested).
//   "show me how to…", "where is…"   -> guide (point, never click)
//   "do this for me", "open…", "type…" -> do (take control)
//   "stop", "cancel"                   -> stop the Do task
// While a Do task is paused or has just asked a question, the next words
// continue it, unless they clearly ask for something else.

export type ModeSetting = 'auto' | 'guide' | 'do';
export type TaskState = 'none' | 'paused' | 'awaiting' | 'confirming';
export type Route = 'guide' | 'do' | 'continue' | 'stop' | 'approve' | 'decline';

const STOP = /^(?:ok(?:ay)?[, ]+)?(?:stop|cancel|abort|halt|never ?mind|forget it|that's enough|quit)\b[\s\S]{0,20}$/i;

const GUIDE = [
  /\bshow me\b/i,
  /\bhow (?:do|can|would|should) (?:i|you|we)\b/i,
  /\bhow to\b/i,
  /\bwhere(?:'s| is| are| do| can| would)\b/i,
  /\bwhat(?:'s| is| are| does| do)\b/i,
  /\bwhich\b/i,
  /\bexplain\b/i,
  /\bteach me\b/i,
  /\bwalk me through\b/i,
  /\bpoint (?:me |to |at )/i,
  /\bcan you see\b/i,
  /\bwhy\b/i,
];

/** Things the agent can do on screen. */
const VERB =
  '(?:open|click|tap|type|write|press|close|go to|navigate(?: to)?|scroll|search(?: for)?|find|make|create|send|save|select|copy|paste|move|drag|fill(?: in| out)?|start|launch|switch(?: to)?|turn(?: on| off)?|set(?: up)?|rename|delete|empty|play|pause|maximi[sz]e|minimi[sz]e|quit|change|enable|disable|install|log ?in|sign ?in|add|remove|book|order|reply|download|upload|check|look up|put|bring up|pull up)';

/** Spoken lead-ins people put before a command: "hey", "um", "so", "okay". */
const LEAD = String.raw`(?:(?:hey|hi|so|um+|uh+|er+|erm|right|alright|all right|ok(?:ay)?|please|now|then|and|buddy|voice buddy|claude|go and|just)\b[\s,.!]*)*`;

const DO = [
  /\b(?:do|handle|finish|complete|fix) (?:it|this|that) for me\b/i,
  /\bfor me\b/i,
  /\b(?:go ahead|take over|take control)\b/i,
  new RegExp(String.raw`\b(?:can|could|would|will) you (?:please )?(?:go and |just )?${VERB}\b`, 'i'),
  new RegExp(String.raw`\b(?:i (?:want|need)|i'd like|i would like) you to (?:please )?(?:go and |just )?${VERB}\b`, 'i'),
  new RegExp(String.raw`\b(?:let's|let us) ${VERB}\b`, 'i'),
  new RegExp(String.raw`^${LEAD}${VERB}\b`, 'i'),
];

const CONTINUE = /^(?:yes|yeah|yep|sure|ok(?:ay)?|go ahead|do it|continue|carry on|keep going|resume|proceed|go on|please do|that's (?:fine|right|correct))\b/i;

/** A clear yes to "Shall I go ahead?". Anything else is not a yes. */
const YES = /^(?:(?:yes|yeah|yep|yup|sure|ok(?:ay)?|alright|all right|go ahead|do it|send it|please do|confirm(?:ed)?|approved?|correct|that's (?:fine|right|correct)|go for it|proceed)\b[\s,.!]*)+(?:please|thanks?|thank you|go ahead|do it|send it)?[\s.!]*$/i;

export function routeRequest(text: string, setting: ModeSetting, task: TaskState): Route {
  const t = text.trim();
  if (task !== 'none' && STOP.test(t)) return 'stop';
  // Waiting for a yes: only a clear yes approves; any other words decline and
  // go to Claude, whatever the mode setting.
  if (task === 'confirming') return YES.test(t) ? 'approve' : 'decline';
  if (setting === 'guide') return 'guide';

  if (task !== 'none') {
    // Short replies and instructions go to the task; a clear question to Guide.
    if (CONTINUE.test(t)) return 'continue';
    if (setting !== 'do' && GUIDE.some((r) => r.test(t)) && !DO.some((r) => r.test(t))) return 'guide';
    return 'continue';
  }

  if (setting === 'do') return 'do';
  if (DO.some((r) => r.test(t)) && !/^\s*(?:show me|how)\b/i.test(t)) return 'do';
  return 'guide';
}

/** Spoken stop words also work with nothing running (they end speech). */
export function isStopWord(text: string): boolean {
  return STOP.test(text.trim());
}
