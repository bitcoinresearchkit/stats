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
  /** @param {string} m a month, `YYYY-MM` */
  month: (m) => monthName.format(new Date(`${m}-15`)),
};
const monthName = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });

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
  for (const [id, name] of [['f', 'F Squares'], ['t', 'T Table'], ['g', 'G'], ['h', 'H'], ['d', 'D'], ['e', 'E'], ['a', 'A'], ['b', 'B'], ['c', 'C'], ['current', 'Now']]) {
    const a = document.createElement('a');
    a.href = id === 'current' ? '../../index.html' : `../${id}/`;
    a.textContent = name;
    a.style.cssText = `padding:10px 9px;border-radius:7px;text-decoration:none;color:${id === current ? '#111' : '#ddd'};background:${id === current ? '#eee' : 'transparent'}`;
    nav.append(a);
  }
  document.body.append(nav);
}

// ---------------------------------------------------------------- round 2: the numbers every direction shows

/** What a route family is used for, in plain words; families not named here are "other API calls". */
const USE = {
  'API address': 'Look up an address', 'API series': 'Read a data series', 'API tx': 'Check a transaction',
  'API block': 'Read blocks', 'API blocks': 'Read blocks', 'API block-height': 'Read blocks',
  'API urpd': 'See at what price coins last moved', 'API oracle': 'Get the price', 'API prices': 'Get the price', 'API historical-price': 'Get the price',
  'API fees': 'Check fees and the mempool', 'API mempool': 'Check fees and the mempool', 'API mempool-blocks': 'Check fees and the mempool',
  'API mining': 'Follow mining', 'API difficulty-adjustment': 'Follow mining',
  'API server': 'Check the server', 'API health': 'Check the server', 'API version': 'Check the server',
  'Pages studio': 'Open Studio', 'Pages explorer': 'Open the Explorer',
};

/** A route's family: its kind and first folder, `/api/` and `/api/v1/` left out. */
function family(kind, route) {
  const segs = route.slice(route.indexOf('/') + 1).split('/');
  if (kind !== 'API') return `${kind} ${segs[0] || '/'}`;
  const s = segs[0] === 'api' ? segs.slice(1) : segs;
  return `API ${(s[0] === 'v1' ? s[1] : s[0]) ?? ''}`;
}

/** Requests per use over days: [{use, kind, n}], biggest first. */
export function uses(days) {
  /** @type {Map<string, {use: string, kind: string, n: number}>} */
  const m = new Map();
  for (const d of days) for (const [kind, rs] of Object.entries(d.routes?.counts ?? {})) for (const [r, [n]] of Object.entries(rs)) {
    const use = kind === 'MCP' ? 'AI agents, over MCP' : USE[family(kind, r)] ?? (kind === 'API' ? 'Other API calls' : 'Other pages');
    const u = m.get(use) ?? { use, kind, n: 0 };
    u.n += n;
    m.set(use, u);
  }
  return [...m.values()].sort((a, b) => b.n - a.n);
}

export const median = (xs) => {
  const s = xs.filter((x) => x != null).sort((a, b) => a - b), h = s.length >> 1;
  return s.length ? (s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2) : null;
};
const add = (rs, f) => rs.reduce((s, r) => s + (r[f] ?? 0), 0);
const AI = ['AI Crawler', 'AI Assistant', 'AI Search'];

/** The numbers every round-2 direction shows, from load()'s result. */
export function stats(d) {
  const routed = d.full.filter((x) => x.routes);
  const month = routed.slice(-30);
  const day = d.full.at(-1);
  // Monthly medians of unique IPs a day: the whole zone, every day of the history.
  /** @type {Map<string, number[]>} */
  const byMonth = new Map();
  for (const x of d.full) byMonth.set(x.date.slice(0, 7), [...(byMonth.get(x.date.slice(0, 7)) ?? []), x.uniques]);
  const months = [...byMonth].filter(([, v]) => v.length >= 10).map(([m, v]) => ({ month: m, uniques: median(v), days: v.length }));
  const kinds = { API: 0, Pages: 0, MCP: 0 };
  const u = uses(month);
  for (const x of u) kinds[x.kind] += x.n;
  const routedAll = kinds.API + kinds.Pages + kinds.MCP;
  const bots = sum(month, 'bots');
  const botAll = bots.reduce((s, [, v]) => s + v, 0);
  const of = (c) => bots.find(([k]) => k === c)?.[1] ?? 0;
  const verified = bots.filter(([k]) => k).reduce((s, [, v]) => s + v, 0);
  const hours = d.hours.slice(-24), week = d.hours.slice(-24 * 8, -24);
  const share = (hs, test) => { const all = add(hs, 'requests'); return all ? hs.reduce((s, h) => s + Object.entries(h.status ?? {}).filter(([k]) => test(k)).reduce((a, [, v]) => a + v, 0), 0) / all : null; };
  const serving = d.now.tunnels.filter((t) => t.public);
  return {
    day, month, routedAll, kinds, uses: u, months,
    first: months[0], last: months.at(-1),
    growth: months.at(-1).uniques / months[0].uniques,
    peak: d.full.reduce((a, b) => (b.uniques > a.uniques ? b : a)),
    totals: { requests: add(month, 'requests'), pageViews: add(month, 'pageViews'), bytes: add(month, 'bytes'), cached: add(month, 'cachedBytes') / add(month, 'bytes'), uniques: median(month.map((x) => x.uniques)) },
    bots: { all: botAll, verified, ai: AI.map((c) => [c, of(c)]), search: of('Search Engine Crawler'), list: bots.filter(([k]) => k) },
    countries: sum(month, 'countries'),
    up: {
      servers: serving.reduce((s, t) => s + (t.status === 'healthy' ? t.servers : 0), 0),
      p50: median(hours.map((h) => h.origin?.p50)), p95: median(hours.map((h) => h.origin?.p95)),
      p50week: median(week.map((h) => h.origin?.p50)), p95week: median(week.map((h) => h.origin?.p95)),
      errors: share(hours, (k) => k[0] === '5'), errorsWeek: share(week, (k) => k[0] === '5'),
      ok: share(hours, (k) => k[0] === '2' || k[0] === '3'),
      requests: add(hours, 'requests'), hours,
    },
    window: { from: month[0].date, to: month.at(-1).date },
  };
}

/** Every other breakdown the data holds, over days: [{title, list}] (counts, biggest first). */
export const BREAKDOWNS = [
  ['status', 'Status codes'], ['contentTypes', 'Content types'], ['browsers', 'Browser families'], ['os', 'Operating systems'],
  ['devices', 'Device types'], ['ipClasses', 'IP reputation classes'], ['cache', 'Cache status'], ['http', 'HTTP versions'],
  ['tls', 'TLS versions'], ['colos', 'Cloudflare locations'], ['firewallActions', 'Firewall actions'], ['firewallSources', 'Firewall features'], ['firewallRules', 'Firewall rules'],
];

/** The sieve's numbers: kinds of record Cloudflare offers, by what we do with them. */
export function sieve(marks) {
  const n = { published: 0, grouped: 0, withheld: 0, unread: 0 };
  for (const m of marks.values()) n[m.mark]++;
  return { ...n, all: marks.size };
}
