// The fake app screen used by the pointing test: a toolbar, a sidebar and a
// settings form, with every labelled control marked data-t so the test knows
// where each one really is. Pure, so it can be unit tested.

export interface CalibrationTarget {
  label: string;
  kind: 'button' | 'item' | 'switch' | 'field';
}

const TOOLBAR = ['New', 'Open', 'Save', 'Share', 'Export', 'Print', 'Undo', 'Redo'];
const SIDEBAR = ['General', 'Appearance', 'Wallpaper', 'Notifications', 'Sound', 'Focus', 'Privacy', 'Battery', 'Network', 'Bluetooth', 'Keyboard', 'Displays'];
const SWITCHES = ['Dark mode', 'Show seconds', 'Auto update', 'Night shift'];
const FIELDS = ['Computer name', 'Search'];

/** A small deterministic random generator, so a seed reproduces a layout. */
export function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0x100000000;
  };
}

function shuffle<T>(items: readonly T[], rand: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

export function buildCalibrationPage(seed: number, count = 5): { html: string; targets: CalibrationTarget[] } {
  const rand = rng(seed);
  const toolbar = shuffle(TOOLBAR, rand);
  const sidebar = shuffle(SIDEBAR, rand).slice(0, 10);
  const switches = shuffle(SWITCHES, rand);
  const pad = Math.floor(rand() * 120);

  const all: CalibrationTarget[] = [
    ...toolbar.map((label) => ({ label, kind: 'button' as const })),
    ...sidebar.map((label) => ({ label, kind: 'item' as const })),
    ...switches.map((label) => ({ label, kind: 'switch' as const })),
    ...FIELDS.map((label) => ({ label, kind: 'field' as const })),
  ];
  const targets = shuffle(all, rand).slice(0, count);

  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}body{margin:0;width:1280px;height:800px;overflow:hidden;font:13px -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f4f4f6;color:#1d1d1f}
.bar{height:52px;display:flex;align-items:center;gap:6px;padding:0 16px 0 ${16 + pad}px;background:#e9e9ee;border-bottom:1px solid #d0d0d6}
.bar button{border:1px solid #c8c8cf;background:#fff;border-radius:6px;padding:6px 12px;font:inherit}
.main{display:flex;height:748px}.side{width:${210 + Math.floor(rand() * 60)}px;padding:12px 8px;background:#ececf0;border-right:1px solid #d0d0d6}
.side div{padding:7px 12px;border-radius:6px;margin-bottom:2px}.side div:nth-child(3){background:#d6e4ff}
.content{flex:1;padding:${24 + Math.floor(rand() * 60)}px 40px}h1{font-size:22px;margin:0 0 20px}
.row{display:flex;align-items:center;justify-content:space-between;max-width:${520 + Math.floor(rand() * 200)}px;padding:12px 16px;background:#fff;border:1px solid #e0e0e6;border-radius:8px;margin-bottom:10px}
.sw{width:38px;height:22px;border-radius:11px;background:#34c759;position:relative}.sw::after{content:'';position:absolute;right:2px;top:2px;width:18px;height:18px;border-radius:50%;background:#fff}
input{width:240px;padding:6px 8px;border:1px solid #c8c8cf;border-radius:6px;font:inherit}
</style></head><body>
<div class="bar">${toolbar.map((t) => `<button data-t="${esc(t)}">${esc(t)}</button>`).join('')}</div>
<div class="main"><div class="side">${sidebar.map((t) => `<div data-t="${esc(t)}">${esc(t)}</div>`).join('')}</div>
<div class="content"><h1>Settings</h1>
${switches.map((t) => `<div class="row"><span>${esc(t)}</span><div class="sw" data-t="${esc(t)}"></div></div>`).join('')}
${FIELDS.map((t) => `<div class="row"><span>${esc(t)}</span><input data-t="${esc(t)}" value=""></div>`).join('')}
</div></div></body></html>`;
  return { html, targets };
}

/** The question the test asks for one target. */
export function questionFor(t: CalibrationTarget): string {
  switch (t.kind) {
    case 'button':
      return `Where is the ${t.label} button?`;
    case 'item':
      return `Where is ${t.label} in the sidebar?`;
    case 'switch':
      return `Where is the switch for ${t.label}?`;
    case 'field':
      return `Where is the ${t.label} text box?`;
  }
}
