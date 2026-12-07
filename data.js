// @ts-check
// Reads data/ as pull.py writes it and works out the counts the page shows.

const BASE = new URL('data/', import.meta.url);
/** @param {string} name */
const get = (name) => fetch(new URL(name, BASE)).then((r) => {
  if (!r.ok) throw new Error(`data/${name}: HTTP ${r.status}`);
  return r.json();
});

/** Every stored day, with their hours flattened, plus now.json and inventory.json. */
export async function load() {
  const [index, now, inv] = await Promise.all([get('index.json'), get('now.json'), get('inventory.json')]);
  const files = await Promise.all(index.months.map((m) => get(`${m}.json`)));
  const days = files.flatMap((f) => Object.entries(f).map(([date, d]) => ({ date, ...d }))).sort((a, b) => a.date.localeCompare(b.date));
  const hours = days.flatMap((d) => Object.entries(d.hours ?? {}).map(([h, r]) => ({ t: Date.parse(`${d.date}T${h}:00:00Z`), ...r })));
  const through = Date.parse(now.through);
  // The last day pull.py finished: today is still filling in.
  const full = days.filter((d) => d.date < now.through.slice(0, 10) && d.requests);
  return { now, inv, days, hours: hours.filter((h) => h.t <= through), full, marks: marks(inv) };
}

/** Each field's place: published, grouped, withheld (named, with a reason) or unread. */
function marks(inv) {
  /** @type {Map<string, {mark: string}>} */
  const m = new Map();
  for (const p of inv.policy) {
    const mark = p.mark === 'not published' ? (p.what === 'Everything else' ? 'unread' : 'withheld') : p.mark;
    for (const f of p.fields) m.set(f, { mark });
  }
  return m;
}

/** The sieve's numbers: kinds of record Cloudflare offers, by what we do with them. */
export function sieve(marks) {
  const n = { published: 0, grouped: 0, withheld: 0, unread: 0 };
  for (const m of marks.values()) n[m.mark]++;
  return { ...n, all: marks.size };
}

/** Sums a stored breakdown's counts over days, biggest first. */
export function sum(days, field) {
  /** @type {Map<string, number>} */
  const out = new Map();
  for (const d of days) for (const [k, v] of Object.entries(d[field]?.counts ?? {})) out.set(k, (out.get(k) ?? 0) + v);
  return [...out].sort((a, b) => b[1] - a[1]);
}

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
function uses(days) {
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
const AI = ['AI Crawler', 'AI Assistant', 'AI Search'];

/** The last 24 hours to the end of the last pull, and the 7 days before them. */
export function lastDay(d) {
  const end = Date.parse(d.now.through), H = 36e5;
  return { recent: d.hours.filter((h) => h.t >= end - 24 * H && h.t < end), before: d.hours.filter((h) => h.t >= end - 192 * H && h.t < end - 24 * H) };
}
/** A typical hour's answer time (the median of the hours' `p50` or `p95`), in ms. */
export const answerTime = (hs, q) => median(hs.map((h) => h.origin?.[q]));

/** The 30 days' counts (the last 30 full days with routes, all public hosts) and the last 24 hours' answer times. */
export function stats(d) {
  const month = d.full.filter((x) => x.routes).slice(-30);
  const kinds = { API: 0, Pages: 0, MCP: 0 };
  const u = uses(month);
  for (const x of u) kinds[x.kind] += x.n;
  const bots = sum(month, 'bots');
  const of = (c) => bots.find(([k]) => k === c)?.[1] ?? 0;
  const { recent } = lastDay(d);
  return {
    month, kinds, uses: u, routedAll: kinds.API + kinds.Pages + kinds.MCP,
    bots: { all: bots.reduce((s, [, v]) => s + v, 0), verified: bots.filter(([k]) => k).reduce((s, [, v]) => s + v, 0), ai: AI.map((c) => [c, of(c)]), search: of('Search Engine Crawler'), list: bots.filter(([k]) => k) },
    countries: sum(month, 'countries'),
    up: {
      servers: d.now.tunnels.filter((t) => t.public).reduce((s, t) => s + (t.status === 'healthy' ? t.servers : 0), 0),
      p50: answerTime(recent, 'p50'), p95: answerTime(recent, 'p95'),
    },
    window: { from: month[0].date, to: month.at(-1).date },
  };
}

// ---------------------------------------------------------------- uptime: every request, answered or failed
/** A day is bad when more than 1 request in 1,000 failed. */
export const BAD = 0.001;

/** The kinds of failed request, by status: Cloudflare's 530 when no tunnel reaches Bitview's servers, its gateway codes
 * when they don't answer, and every other 5xx as Bitview's own error. First match wins. */
export const FAILS = [
  ['tunnel', 'Not connected', (/** @type {string} */ k) => k === '530'],
  ['servers', 'Not answering', (/** @type {string} */ k) => k === '502' || k === '504' || /^52\d$/.test(k)],
  ['ours', 'Our errors', (/** @type {string} */ k) => k[0] === '5'],
];
/** The FAILS entry a status code falls under, undefined when it isn't a failure. */
export const failOf = (/** @type {string} */ k) => FAILS.find(([, , test]) => test(k));

/**
 * Answers over some [status counts, sample interval] parts: all, failed and its rate, failed by kind with its label and each code's count, and the variance
 * of the failed count from Cloudflare's sample. Keeping 1 request in N and scaling up gives a count of F a variance of
 * F × (N - 1): none for exact days (N = 1). `sampled` is the coarsest N, for when nothing failed.
 * @param {[Record<string, number>, number][]} parts
 */
export function tally(parts) {
  const t = { all: 0, failed: 0, rate: 0, variance: 0, sampled: 1, /** @type {Record<string, {label: string, n: number, codes: Record<string, number>}>} */ by: {} };
  for (const [counts, n] of parts) for (const [k, v] of Object.entries(counts)) {
    t.all += v;
    t.sampled = Math.max(t.sampled, n);
    const kind = failOf(k);
    if (!kind) continue;
    t.failed += v;
    t.variance += v * (n - 1);
    const b = (t.by[kind[0]] ??= { label: kind[1], n: 0, codes: {} });
    b.n += v;
    b.codes[k] = (b.codes[k] ?? 0) + v;
  }
  t.rate = t.all && t.failed / t.all;
  return t;
}

/** A slot a day: the 365 full days before today, then today so far from its hours. A day without status counts, or
 * with none recorded, has no tally: missing, never zero. Today is the day of the last complete hour, so at midnight it's
 * the day just ended, not one with nothing in it yet. */
export function uptimeDays(d) {
  const today = new Date(Date.parse(d.now.through) - 1).toISOString().slice(0, 10), start = Date.parse(today), byDate = new Map(d.days.map((x) => [x.date, x]));
  const slots = [];
  for (let i = 365; i >= 1; i--) {
    const date = new Date(start - i * 864e5).toISOString().slice(0, 10), st = byDate.get(date)?.status;
    slots.push({ date, today: false, parts: st ? [[st.counts, st.sampleInterval]] : null });
  }
  const hs = d.hours.filter((h) => h.t >= start && h.status);
  slots.push({ date: today, today: true, parts: hs.length ? hs.map((h) => [h.status, h.sampleInterval]) : null });
  return slots.map((s) => {
    const t = s.parts && tally(s.parts);
    return { ...s, t: t?.all ? t : null };
  });
}

/** Every other breakdown the data holds: [field, title]. */
export const BREAKDOWNS = [
  ['status', 'Status codes'], ['contentTypes', 'Content types'], ['browsers', 'Browser families'], ['os', 'Operating systems'],
  ['devices', 'Device types'], ['ipClasses', 'IP reputation classes'], ['cache', 'Cache status'], ['http', 'HTTP versions'],
  ['tls', 'TLS versions'], ['colos', 'Cloudflare locations'], ['firewallActions', 'Firewall actions'], ['firewallSources', 'Firewall features'], ['firewallRules', 'Firewall rules'],
];

/** Cloudflare's own figures for Dec 3, read through its API on 12-04: the page's count against them. */
export const CHECK = { date: '2026-12-03', exact: 5611441, sampledZone: 5640782, page: 5188839 };
