// @ts-check
// Shared by the rough directions only: reads data/ as pull.py writes it.

const BASE = new URL('../data/', import.meta.url);
/** @param {string} name */
const get = (name) => fetch(new URL(name, BASE)).then((r) => {
  if (!r.ok) throw new Error(`data/${name}: HTTP ${r.status}`);
  return r.json();
});

/** The last `months` months of days, with their hours flattened, plus now.json and inventory.json. */
export async function load(months = 4) {
  const [index, now, inv] = await Promise.all([get('index.json'), get('now.json'), get('inventory.json')]);
  const files = await Promise.all(index.months.slice(-months).map((m) => get(`${m}.json`)));
  const days = files.flatMap((f) => Object.entries(f).map(([date, d]) => ({ date, ...d }))).sort((a, b) => a.date.localeCompare(b.date));
  const hours = days.flatMap((d) => Object.entries(d.hours ?? {}).map(([h, r]) => ({ t: Date.parse(`${d.date}T${h}:00:00Z`), ...r })));
  const through = Date.parse(now.through);
  // The last day pull.py finished: today is still filling in.
  const full = days.filter((d) => d.date < now.through.slice(0, 10) && d.requests);
  return { now, inv, days, hours: hours.filter((h) => h.t <= through), full, marks: marks(inv) };
}

/** Each field's place: published, grouped, withheld (named, with a reason) or unread. */
function marks(inv) {
  /** @type {Map<string, {mark: string, what: string, how: string, kept: string}>} */
  const m = new Map();
  for (const p of inv.policy) {
    const mark = p.mark === 'not published' ? (p.what === 'Everything else' ? 'unread' : 'withheld') : p.mark;
    for (const f of p.fields) m.set(f, { mark, what: p.what, how: p.how, kept: p.kept });
  }
  return m;
}

/** Sums a stored breakdown's counts over days. */
export function sum(days, field) {
  /** @type {Map<string, number>} */
  const out = new Map();
  for (const d of days) for (const [k, v] of Object.entries(d[field]?.counts ?? {})) out.set(k, (out.get(k) ?? 0) + v);
  return [...out].sort((a, b) => b[1] - a[1]);
}

/** Requests per kind (API, Pages, MCP) and per route, over days. */
export function routes(days) {
  /** @type {Map<string, number>} */
  const kinds = new Map();
  /** @type {Map<string, number>} */
  const each = new Map();
  for (const d of days) for (const [kind, rs] of Object.entries(d.routes?.counts ?? {})) for (const [r, [n]] of Object.entries(rs)) {
    kinds.set(kind, (kinds.get(kind) ?? 0) + n);
    each.set(r, (each.get(r) ?? 0) + n);
  }
  return { kinds: [...kinds].sort((a, b) => b[1] - a[1]), each: [...each].sort((a, b) => b[1] - a[1]) };
}

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat('en');
const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 });
export const fmt = {
  /** @param {number} n */ count: (n) => compact.format(n),
  /** @param {number} n */ whole: (n) => whole.format(n),
  /** @param {number} n */ pct: (n) => percent.format(n),
  /** @param {number} n */
  bytes(n) {
    const u = ['B', 'kB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (n >= 1000 && i < u.length - 1) (n /= 1000), i++;
    return `${n.toFixed(n < 10 ? 1 : 0)} ${u[i]}`;
  },
  day: new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format,
  clock: new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }).format,
};

const regions = new Intl.DisplayNames(['en'], { type: 'region' });
/** @param {string} code */
export function country(code) {
  if (code === 'T1') return 'Tor';
  if (code === 'XX') return 'Unknown';
  try { return regions.of(code) ?? code; } catch { return code; }
}

/** The preview's direction switch; `?shot` hides it so screenshots show the page alone. */
export function switcher(current) {
  document.documentElement.classList.remove('loading');
  if (new URLSearchParams(location.search).has('shot')) return;
  const nav = document.createElement('nav');
  nav.setAttribute('aria-label', 'Directions');
  nav.style.cssText = 'position:fixed;z-index:99;left:50%;bottom:max(12px,env(safe-area-inset-bottom));transform:translateX(-50%);display:flex;gap:2px;padding:3px;border-radius:10px;background:rgb(20 20 24/.88);font:600 13px/1 system-ui;backdrop-filter:blur(8px)';
  for (const [id, name] of [['a', 'A Sieve'], ['b', 'B Record'], ['c', 'C Hours'], ['current', 'Now']]) {
    const a = document.createElement('a');
    a.href = id === 'current' ? '../../index.html' : `../${id}/`;
    a.textContent = name;
    a.style.cssText = `padding:10px 12px;border-radius:7px;text-decoration:none;color:${id === current ? '#111' : '#ddd'};background:${id === current ? '#eee' : 'transparent'}`;
    nav.append(a);
  }
  document.body.append(nav);
}
