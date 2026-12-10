// @ts-check
// Draws the page from data.js's counts: every count in squares, the history first, then what Bitview is used for, who
// reads it, from where, how fast, everything else and how we count.
import { load, stats, sum, sieve, median, lastDay, answerTime, BREAKDOWNS, CHECK, BAD, failOf, tally, uptimeDays } from './data.js';

// ---------------------------------------------------------------- number and name formats
const whole = new Intl.NumberFormat('en').format;
/** Counts at 3 significant digits: "49.0K". */
const count = new Intl.NumberFormat('en', { notation: 'compact', minimumSignificantDigits: 3, maximumSignificantDigits: 3 }).format;
const long = new Intl.NumberFormat('en', { notation: 'compact', compactDisplay: 'long', maximumSignificantDigits: 3 }).format;
const big = new Intl.NumberFormat('en', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 }).format;
const small = new Intl.NumberFormat('en', { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format;
const fine = new Intl.NumberFormat('en', { style: 'percent', maximumSignificantDigits: 2 }).format;
/** One rule for every share: one decimal from 1%, two below it. */
const share = (/** @type {number} */ x) => (x < 0.0001 ? '<0.01%' : x < 0.01 ? small(x) : big(x));
function bytes(/** @type {number} */ n) {
  const u = ['B', 'kB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1000 && i < u.length - 1) (n /= 1000), i++;
  return `${n.toFixed(n < 10 ? 1 : 0)} ${u[i]}`;
}
const dayOf = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format;
/** "Oct 31", kept on one line. */
const day = (/** @type {string | number} */ t) => dayOf(new Date(t)).replace(' ', ' ');
const clock = (/** @type {string} */ iso) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }).format(new Date(iso));
const monthName = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format;
const MONTH = new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' }).format;
const regions = new Intl.DisplayNames(['en'], { type: 'region' });
function country(/** @type {string} */ code) {
  if (code === 'T1') return 'Tor';
  if (code === 'XX') return 'Unknown';
  try { return regions.of(code) ?? code; } catch { return code; }
}
/** Cloudflare's short names that camel-case splitting can't turn into words. */
const NAMES = {
  json: 'JSON', html: 'HTML', js: 'JavaScript', css: 'CSS', csv: 'CSV', txt: 'Text', md: 'Markdown', xml: 'XML', svg: 'SVG',
  png: 'PNG', jpeg: 'JPEG', webp: 'WebP', ico: 'Icon', woff2: 'Font', bin: 'Binary', webmanifest: 'Web app manifest',
  problem: 'Error details', bic: 'Browser integrity check', firewallManaged: 'Managed rules', MacOSX: 'macOS',
  GoogleBot: 'Googlebot', BingBot: 'Bingbot', AppleBot: 'Applebot', YandexBot: 'YandexBot', 'TLSv1.2': 'TLS 1.2', 'TLSv1.3': 'TLS 1.3',
};
/** Cloudflare's values as words: a name above, else camel case split, "searchEngine" to "Search Engine", "iOS" kept. */
const words = (k) => (k ? NAMES[k] ?? k.replace(/([a-z]{2})([A-Z])/g, '$1 $2').replace(/^[a-z](?![A-Z])/, (c) => c.toUpperCase()) : 'Not a verified bot');
/** The first `n` rows, then the rest as one "N more" row. */
const head = (list, n) => (list.length > n + 1 ? [...list.slice(0, n), [`${list.length - n} more`, list.slice(n).reduce((a, [, v]) => a + v, 0)]] : list);

/** Glues each short word and number to the next word, and the last two words together, so no heading line ends on
 * "a" or "as" and none is one word alone. */
const glue = (/** @type {string} */ text) => text.replace(/(?<=(?:^|\s)(?:a|an|the|of|to|in|on|at|by|as|for|and|or|than|from|[\d.,%×]+))\s/gi, ' ').replace(/\s(?=\S+$)/, ' ');

// ---------------------------------------------------------------- typical days, split at the change of count
/** The first day counted for the public hosts alone; every day before it counts the whole zone (pull.py, header). */
const changeDay = (/** @type {any[]} */ days) => days.find((x) => x.hosts)?.date;

/**
 * Typical days (medians) of `read` per period, split at `from` so no period mixes the two counts. Periods with fewer
 * than `least` days are left out.
 * @returns {{key: string | number, first: string, run: number, v: number, days: number}[]} run 0 before the change, 1 from it
 */
function typical(days, read, from, period, least) {
  const groups = new Map();
  for (const x of days) {
    const v = read(x);
    if (v == null) continue;
    const run = from && x.date >= from ? 1 : 0, key = period(x.date), id = `${run} ${key}`;
    if (!groups.has(id)) groups.set(id, { key, first: x.date, run, vs: [] });
    groups.get(id).vs.push(v);
  }
  return [...groups.values()].filter((g) => g.vs.length >= least).map(({ vs, ...g }) => ({ ...g, v: median(vs), days: vs.length }));
}
/** A typical day of each month with 3 days or more: the current month shows within days, and October's one day after the change stays out. */
const monthly = (days, read, from) => typical(days, read, from, (date) => date.slice(0, 7), 3);
/** A typical day of each week with 4 days or more, the weeks counted from the change so none straddles it. */
const weekly = (days, read, from) => typical(days, read, from, (date) => Math.floor((Date.parse(date) - Date.parse(from)) / 6048e5), 4);

/** The smallest of 1, 2, 2.5 and 5 times a power of ten that keeps the biggest value within `most` squares. */
function unitFor(max, most) {
  const x = max / most, p = 10 ** Math.floor(Math.log10(x));
  return p * [1, 2, 2.5, 5, 10].find((m) => m * p >= x);
}

/** Month columns' labels: every month on desktop, every third on the phone counted back from the last, each width's
 * first label of a year with the year under it. The last month says "so far" until its last day is counted. */
function months(list) {
  const n = list.length, onPhone = (i) => n <= 8 || (n - 1 - i) % 3 === 0;
  const open = (m, i) => i === n - 1 && m.days < new Date(Date.UTC(...m.key.split('-').map(Number), 0)).getUTCDate();
  let lp = '', ld = '';
  return list.map((m, i) => {
    const year = String(m.key).slice(0, 4), yp = onPhone(i) && year !== lp, yd = year !== ld;
    if (onPhone(i)) lp = year;
    ld = year;
    return { ...m, label: MONTH(new Date(`${m.key}-15`)) + (open(m, i) ? '<br>so far' : ''), year, yp, yd, np: !onPhone(i) };
  });
}
/** Week columns' labels: the first day each one holds. */
const weeks = (list) => list.map((w) => ({ ...w, label: day(w.first) }));

/** "15 times", or "at least 18 times" when the last column counts the public sites alone and the same month a year
 * before all of them (the public sites are part of all of them, day by day, so their median can only be lower). */
function times(cols) {
  const last = cols.at(-1), y = `${Number(String(last.key).slice(0, 4)) - 1}${String(last.key).slice(4)}`;
  const ago = cols.find((c) => c.key === y) ?? cols[0], r = last.v / ago.v;
  return last.run === ago.run ? `${Math.round(r)} times` : `at least ${Math.floor(r)} times`;
}

// ---------------------------------------------------------------- the chart form: columns of squares
/**
 * Columns of squares, one for every `unit` (rounded, one at least above 0), bottoms aligned, with `top(value, last)`
 * written over the first column, the last, and the last before the change. `over` draws outlined squares on top, up
 * to that value. A chart whose columns cross the change gets a gap with a dashed line there; both runs are drawn alike,
 * so the line and its key say what changed. The words `say` sit above the first `k` share of columns, [phone,
 * desktop]; 0 puts them above all of them.
 * @param {{cols: any[], unit: number, say: string, c: string, per: [number, number], k?: [number, number],
 *   top: (v: number, last: boolean) => string}} o
 */
function columns(o) {
  const n = o.cols.length, at = o.cols.findIndex((c) => c.run === 1), split = at > 0;
  const tracks = split ? `repeat(${at}, minmax(0, 1fr)) var(--brk) repeat(${n - at}, minmax(0, 1fr))` : `repeat(${n}, minmax(0, 1fr))`;
  const [kp, kd] = (o.k ?? [0, 0]).map((r) => (r ? Math.round(n * r) : n));
  const shown = new Set([0, n - 1, at - 1]);
  const squares = (v) => (v > 0 ? Math.max(1, Math.round(v / o.unit)) : 0);
  const under = (i) => [i < kp && 'u-p', i < kd && 'u-d'];
  const html = o.cols.map((c, i) => {
    const filled = squares(c.v), open = c.over == null ? 0 : Math.max(0, squares(c.over) - filled);
    const year = c.yp || c.yd ? `<span class="y${c.yp ? ' yp' : ''}${c.yd ? ' yd' : ''}">${c.year}</span>` : '';
    const cls = ['col', ...under(i), c.np && 'np'].filter(Boolean).join(' ');
    return `<div class="${cls}" aria-hidden="true"><b>${shown.has(i) ? o.top(c.v, i === n - 1) : ''}</b><span>${'<i></i>'.repeat(filled)}${'<i class="o"></i>'.repeat(open)}</span><small>${c.label}${year}</small></div>`;
  });
  if (split) html.splice(at, 0, `<em class="${['brk', ...under(at)].filter(Boolean).join(' ')}" aria-hidden="true"></em>`);
  const over = (k) => k + (split && at < k ? 1 : 0);
  return `<figure class="cols num" style="--tracks:${tracks};--kp:${over(kp)};--kd:${over(kd)};--pp:${o.per[0]};--pd:${o.per[1]};--c:${o.c}"><div class="say">${o.say}</div>${html.join('')}</figure>`;
}

/** What one square stands for, with a square of the chart's colour. */
const unit = (/** @type {string} */ what) => `<p class="unit"><i></i><span>One square: ${what}</span></p>`;

/** The key of the dashed line in a chart that crosses the change of count. */
const change = (from) => `<p class="unit change"><i></i><span>At the dashed line, ${day(from)}, the count narrows from all of Bitview's sites, development ones included, to the public sites alone.</span></p>`;

/** What one square of a band stands for: a round unit that keeps the biggest row to about 100 squares, so no row
 * fills the screen and the small ones still differ. */
const perSquare = (rows) => unitFor(Math.max(...rows.map(([, n]) => n)), 100);

/** Ranked counts as bands of squares, one for every `unit`, rounded: [label, count, colour?] rows, shares of `total`. */
const bands = (rows, unit, total) => `<ol class="bands num">${rows.map(([k, n, c]) => `<li style="${c ? `--c:${c}` : ''}"><p><span>${k}</span><b>${count(n)}</b><span>${share(n / total)}</span></p><div aria-hidden="true">${'<i></i>'.repeat(Math.max(1, Math.round(n / unit)))}</div></li>`).join('')}</ol>`;

// ---------------------------------------------------------------- is it up: the header's status
const total = (hs, f) => hs.reduce((a, h) => a + (f(h) ?? 0), 0);
/** Requests answered with a status matching `test`, out of all, over hours. */
const statusShare = (hs, test) => {
  const all = total(hs, (h) => Object.values(h.status ?? {}).reduce((a, v) => a + v, 0));
  return all ? total(hs, (h) => Object.entries(h.status ?? {}).reduce((a, [k, v]) => a + (test(k) ? v : 0), 0)) / all : null;
};
/**
 * The checks over the last 24 hours, each against its usual level (the 7 days before). Only what a visitor feels, the
 * servers answering, errors and answer times, has an `off` rule: past `limit` and, when it has `times` and a usual to
 * compare, that many times the usual. Failed requests have no `times`: past a bad day's share is off, however long it
 * lasts. The others are shown with their usual and never raise the status line.
 * @type {{label: string, read: (hs: any[]) => number | null, f: (n: number) => string, note: string, off?: [number, number?]}[]}
 */
const CHECKS = [
  { label: "Couldn't reach the servers", read: (hs) => statusShare(hs, (k) => ['tunnel', 'servers'].includes(failOf(k)?.[0])), f: fine, off: [BAD], note: 'Not connected (530) or not answering (502, 504, 52x); off above 0.1%, as a bad day' },
  { label: "Bitview's own errors", read: (hs) => statusShare(hs, (k) => failOf(k)?.[0] === 'ours'), f: fine, off: [BAD], note: '500, 503 and any other 5xx; off above 0.1%, as a bad day' },
  { label: 'Client errors (4xx)', read: (hs) => statusShare(hs, (k) => k[0] === '4'), f: share, off: [0.1, 2], note: 'Mostly scanners; off above 10% and 2× usual' },
  { label: '95% of answers took less than', read: (hs) => answerTime(hs, 'p95'), f: (n) => `${Math.round(n)} ms`, off: [1000, 2], note: 'Off above 1 s and 2× usual' },
  { label: 'Firewall events a day', read: (hs) => (hs.length ? (total(hs, (h) => h.firewall) / hs.length) * 24 : null), f: (n) => count(Math.round(n)), note: "Requests Cloudflare's firewall blocked or challenged" },
  { label: 'Served from cache', read: (hs) => { const r = total(hs, (h) => h.requests); return r ? total(hs, (h) => h.cachedRequests) / r : null; }, f: share, note: "Answered by Cloudflare without asking Bitview's servers" },
];

/** Each check against its usual, the servers behind the public hosts, and how old the last pull is. */
function checks(s, d) {
  const { recent, before } = lastDay(d), age = (Date.now() - Date.parse(d.now.pulled)) / 36e5;
  const rows = CHECKS.map(({ label, read, f, off, note }) => {
    const v = read(recent), usual = read(before);
    const isOff = off != null && v != null && v > off[0] && (off[1] == null || usual == null || v > usual * off[1]);
    return [label, v == null ? 'none' : f(v), usual == null ? '' : `usual ${f(usual)}`, isOff, note];
  });
  const serving = d.now.tunnels.filter((t) => t.public);
  rows.unshift(['Servers behind Bitview', `${s.up.servers} healthy`, '', s.up.servers < 2 || serving.some((t) => t.status !== 'healthy'), 'Off below two, or when one is unhealthy']);
  // A stale pull would make every other line old news, so it raises the status line too.
  rows.push(['This page', age < 1 ? 'On time' : `${Math.floor(age)} h old`, `pulled hourly, last at ${clock(d.now.pulled)} UTC`, age > 3, 'Off when the last pull is over 3 hours old']);
  const n = rows.filter((r) => r[3]).length;
  return {
    off: n,
    title: n ? `${n} thing${n > 1 ? 's' : ''} to look at` : 'All fine',
    html: `<p>The last 24 hours to ${clock(d.now.through)} UTC against the 7 days before, for the three public hosts.</p>`
      + rows.map(([label, v, usual, isOff, note]) => `<div class="${isOff ? 'off' : ''}"><span>${label}<small>${note}</small></span><span>${v}${usual ? `<small>${usual}</small>` : ''}</span></div>`).join(''),
  };
}

/** The header's status: one line, closed until asked, never opened by the page itself. */
function status(s, d) {
  const up = checks(s, d), button = document.getElementById('status'), panel = document.getElementById('checks');
  button.textContent = up.title;
  button.classList.toggle('off', up.off > 0);
  panel.innerHTML = up.html;
  button.addEventListener('click', () => {
    const open = button.getAttribute('aria-expanded') !== 'true';
    button.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
  });
  return up;
}

// ---------------------------------------------------------------- the sections
/** The hero: distinct IP addresses on a typical day of each month, the one count with one scope all year. */
function hero(d) {
  const cols = months(monthly(d.full, (x) => x.uniques));
  const u = unitFor(Math.max(...cols.map((c) => c.v)), 45);
  const say = `<h1><span class="x">${times(cols).replace(' times', '×')}</span> ${glue('as many different IP addresses reach Bitview a day as a year ago')}</h1>`
    + unit(`${whole(u)} different IP addresses on a typical day of the month (its median)`)
    + `<p class="sr">${cols.map((c) => `${monthName(new Date(`${c.key}-15`))}: ${whole(c.v)}`).join(', ')}.</p>`;
  return columns({ cols, unit: u, say, c: 'var(--count)', per: [2, 3], k: [0.77, 0.62], top: (v, last) => (last ? `<span class="now">${whole(v)}</span> a day` : whole(v)) })
    + `<p class="close">Cloudflare counts them across all of Bitview's sites, development ones included. We receive only that count and keep no address. One person can use several addresses, and many people can share one.</p>`;
}

/** The three kinds of request, each with its label and colour. */
const KINDS = { API: ['API calls', 'var(--count)'], Pages: ['Pages opened', 'var(--page)'], MCP: ['AI agents, over MCP', 'var(--ai)'] };

/** Requests, page views and data sent on a typical day of each month, the change of count drawn. */
function traffic(d, from) {
  const year = (f) => months(monthly(d.full, (x) => x[f], from));
  const req = year('requests'), u = unitFor(Math.max(...req.map((c) => c.v)), 44), said = times(req);
  const before = d.full.findLast((x) => x.date < from), at = d.full.find((x) => x.date === from);
  const small = (f, title, fm, what) => {
    const cols = year(f), su = unitFor(Math.max(...cols.map((c) => c.v)), 24);
    return columns({ cols, unit: su, c: 'var(--count)', per: [2, 2], top: fm, say: `<h3>${title}, ${times(cols)} a year ago</h3>${unit(`${what(su)} on a typical day of the month`)}` });
  };
  return columns({
    cols: req, unit: u, c: 'var(--count)', per: [2, 3], k: [0, 0.38], top: count,
    say: `<h2>${glue(`${said[0].toUpperCase()}${said.slice(1)} as many requests as a year ago`)}</h2>${unit(`${whole(u)} requests on a typical day of the month (its median)`)}${change(from)}`,
  }) + `<p class="note">At least, because ${monthName(new Date(`${req.at(-1).key}-15`)).split(' ')[0]} counts the public sites alone. On ${day(before.date)} all sites made ${long(before.requests)} requests; on ${day(from)} the public ones alone made ${long(at.requests)}.</p>`
    + `<div class="pair">${small('pageViews', 'Page views a day', count, (x) => `${whole(x)} page views`)}${small('bytes', 'Data sent a day', bytes, (x) => `${bytes(x)} sent`)}</div>`;
}

/** What it's used for, who reads it and from where: the 30 days, all public sites, as bands. */
function thirty(s) {
  const uses = s.uses.map((x) => [x.use, x.n, KINDS[x.kind][1]]);
  const bots = head(s.bots.list, 8).map(([k, v]) => [k, v, k.startsWith('AI') ? 'var(--ai)' : 'var(--page)']);
  const where = head(s.countries, 7).map(([k, v]) => [/^\d+ more$/.test(k) ? k : country(k), v]);
  const USE = perSquare(uses), BOT = perSquare(bots), PLACE = perSquare(where);
  const places = s.countries.reduce((a, [, v]) => a + v, 0), first = country(s.countries[0][0]);
  const use = s.uses[0].use.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase());
  return {
    uses: `<h2>${glue(`${Math.round((s.uses[0].n / s.routedAll) * 100)}% of all requests ${use}`)}</h2>`
      + `<p class="sub">The ${count(s.routedAll)} requests of the 30 days to ${day(s.window.to)}, one square for every ${whole(USE)}, rounded, at least one; shares are of all of them.</p>`
      + `<ul class="key num">${Object.entries(KINDS).map(([k, [label, c]]) => `<li style="--c:${c}">${label}<b>${count(s.kinds[k])}</b><span>${share(s.kinds[k] / s.routedAll)}</span></li>`).join('')}</ul>`
      + bands(uses, USE, s.routedAll),
    who: `<h2>${glue(`AI crawlers outread search engines ${(s.bots.ai[0][1] / s.bots.search).toFixed(1)} to 1`)}</h2>`
      + `<p class="sub">Requests from the bots Cloudflare verifies, by kind, over the same 30 days: ${share(s.bots.verified / s.bots.all)} of all requests, one square for every ${whole(BOT)}.</p>`
      + bands(bots, BOT, s.bots.all)
      + `<p class="note">AI agents also called Bitview's MCP server ${count(s.kinds.MCP)} times in those 30 days, ${share(s.kinds.MCP / s.routedAll)} of requests, counted by protocol rather than by Cloudflare's bot list.</p>`,
    where: `<h2>${glue(`${Math.round((s.countries[0][1] / places) * 100)}% from ${/^United|Netherlands/.test(first) ? 'the ' : ''}${first}`)}</h2>`
      + `<p class="sub">Requests by the country Cloudflare places the IP address in, ${s.countries.length} in all, the same 30 days, one square for every ${whole(PLACE)}.</p>`
      + bands(where, PLACE, places),
  };
}

/** Every failed share rounded to what it can say: the page's share digits, two significant ones below 0.01%, and never
 * finer than Cloudflare's sample supports (twice its error; one sampled-out failure at least). */
function rounded(/** @type {number} */ x, /** @type {{all: number, variance: number, sampled: number}} */ t) {
  const digits = x >= 0.01 ? 1e-3 : x >= 1e-4 ? 1e-4 : 10 ** (Math.floor(Math.log10(x)) - 1);
  const step = Math.max(digits, 10 ** Math.ceil(Math.log10((2 * Math.sqrt(Math.max(t.variance, t.sampled - 1))) / t.all)));
  return { x: Math.round(x / step) * step, step, decimals: Math.max(0, -Math.round(Math.log10(step)) - 2) };
}
/** "0.33%", or "under 0.0001%" when the sample can't tell it from none. */
function failedShare(/** @type {number} */ x, t) {
  const r = rounded(x, t);
  return r.x ? `${(r.x * 100).toFixed(r.decimals)}%` : `under ${(r.step * 100).toFixed(r.decimals)}%`;
}
/** The answered share: "99.9997%". */
const answeredShare = (/** @type {number} */ x, t) => {
  if (!x) return '100%';
  const r = rounded(x, t);
  return `${((1 - r.x) * 100).toFixed(r.decimals)}%`;
};
const dayYear = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format;
const byKind = (t) => Object.values(t.by).sort((a, b) => b.n - a.n);
const isBad = (s) => !s.today && s.t?.rate > BAD;
/** "380 of 114,665,731" when exact; "about 380 of 115 million" when Cloudflare sampled some of it. */
const failedOf = (t) => (t.sampled > 1 ? `about ${whole(t.failed)} of ${long(t.all)}` : `${whole(t.failed)} of ${whole(t.all)}`);
const capital = (/** @type {string} */ s) => s[0].toUpperCase() + s.slice(1);

/** The bad full days: how many, the last one, and the longest run as [first, last] slot indexes. */
function badDays(slots) {
  let n = 0, last = null, from = 0, run = null;
  slots.forEach((s, i) => {
    if (!isBad(s)) return;
    n++;
    if (last !== i - 1) from = i;
    last = i;
    if (!run || i - from > run[1] - run[0]) run = [from, i];
  });
  return { n, last, run };
}

/** Uptime: the share of requests answered in the 30 days and the year, a mark a day, and how many days were bad. */
function uptime(d) {
  const slots = uptimeDays(d), last = slots.at(-2).date, thisYear = slots.at(-1).date.slice(0, 4);
  // Days without a record are left out of both, never counted as fine.
  const month = tally(slots.slice(-31, -1).filter((s) => s.t).flatMap((s) => s.parts));
  const year = tally(slots.slice(0, -1).filter((s) => s.t).flatMap((s) => s.parts));
  const bad = badDays(slots), when = (/** @type {string} */ date) => (date.startsWith(thisYear) ? day(date) : dayYear(new Date(date)));
  // Before the change day the counts are the whole zone's, development sites included: they can't be told apart now.
  const change = changeDay(d.days), mixed = change > slots[0].date;
  // A bad day rises above the square the bigger its failed share: a log scale from the bad-day line (0.1%) to every request.
  const height = (rate) => (0.15 + 0.85 * Math.min(1, Math.log10(rate / BAD) / Math.log10(1 / BAD))).toFixed(2);
  // Two labels on the marks: the longest run, and the worst day since it (or in the year). Each sits beside its mark
  // in the free columns of its row, before or after, up to a bad mark or the row's edge, and is left out with fewer than 5.
  const notes = new Map();
  // Free columns beside slot i, and whether any holds a mark (then the label sits above the squares, else on the baseline).
  const room = (i, dir) => {
    const m = slots[i].date.slice(0, 7);
    let n = 0, marks = false;
    for (let dd = Number(slots[i].date.slice(8)) + dir, j = i + dir; dd >= 1 && dd <= 31; dd += dir, j += dir, n++) {
      const inRow = slots[j]?.date.slice(0, 7) === m;
      if (inRow && isBad(slots[j])) break;
      marks ||= inRow;
    }
    return { n, marks };
  };
  const note = (/** @type {number[]} */ [i, j], text) => {
    const [at, dir] = room(i, -1).n >= 5 ? [i, -1] : room(j, 1).n >= 5 ? [j, 1] : [];
    if (at == null) return;
    const { n, marks } = room(at, dir);
    notes.set(at, `<span class="callout ${dir < 0 ? 'before' : 'after'}${marks ? ' over' : ''}" style="--room:${n}">${text}</span>`);
  };
  const [a, b] = bad.run ?? [-1, -1];
  // A run cut by the year's first day began earlier, so it isn't counted.
  if (b > a) note([a, b], a === 0 ? `bad to ${when(slots[b].date)}` : `${b - a + 1} days in a row`);
  const worst = slots.slice(b + 1).filter(isBad).reduce((w, s) => (!w || s.t.rate > w.t.rate ? s : w), null);
  if (worst) note([slots.indexOf(worst), slots.indexOf(worst)], `${failedShare(worst.t.rate, worst.t)} failed`);
  const months = Map.groupBy(slots.map((s, i) => ({ ...s, i })), (s) => s.date.slice(0, 7));
  const ticks = [1, 10, 20, 31].map((n) => `<span class="tick" style="grid-column:${n + 2}">${n}</span>`).join('') + '<span class="tick m">failed</span>';
  // Newest month on top, under the readout, so today is read first and the oldest trouble sits lowest. Each year is named on its first row.
  const strips = [...months].reverse().map(([m, ss], k, all) => {
    const full = ss.filter((s) => !s.today && s.t), t = full.length && tally(full.flatMap((s) => s.parts));
    const cells = ss.map((s, j) => {
      const cls = [!s.t ? 'n' : isBad(s) ? 'b' : 'g', s.today && 't'].filter(Boolean).join(' ');
      const style = [j === 0 && `grid-column:${Number(s.date.slice(8)) + 2}`, isBad(s) && `--h:${height(s.t.rate)}`].filter(Boolean).join(';');
      return `<i class="${cls}" data-i="${s.i}"${style ? ` style="${style}"` : ''}>${notes.get(s.i) ?? ''}</i>`;
    }).join('');
    const yearStarts = k === 0 || all[k - 1][0].slice(0, 4) !== m.slice(0, 4), x = t ? t.rate : 0;
    return `<span class="yr">${yearStarts ? m.slice(0, 4) : ''}</span><span class="mo">${MONTH(new Date(`${m}-15`))}</span>${cells}<span class="m${x > BAD ? ' hi' : ''}">${t ? (t.failed ? share(x) : '0') : ''}</span>`;
  }).join('');
  const badLine = !bad.n ? 'No bad day in the past year'
    : `${bad.n} bad day${bad.n > 1 ? 's' : ''} in the past year${mixed && slots[bad.last].date < change ? `, all before ${when(change)}, while development sites were counted too` : `; none since ${when(slots[bad.last].date)}`}`;
  const html = `<div class="uphead"><h2>${glue(`${answeredShare(month.rate, month)} of requests answered in the last 30 days`)}</h2>`
    + `<p class="sub">${capital(failedOf(month))} requests failed in the 30 full days to ${day(last)}, counted from real traffic, not test checks.</p></div>`
    + `<figure class="upfig"><h3>${glue(`The past year: ${answeredShare(year.rate, year)} answered`)}</h3>`
    + `<p class="read num" id="upread"></p>`
    + `<div class="days num">${ticks}${strips}<input type="range" min="0" max="${slots.length - 1}" value="${slots.length - 1}" aria-label="A day of the past year: left and right move a day, up and down a month"></div>`
    + `<p class="upkey"><span class="touch">Tap or drag across the marks to read a day.</span><span class="mouse">Hover the marks or use the arrow keys to read a day.</span></p>`
    + `<p class="upkey"><span class="g">A normal day</span><span class="t">Today</span><span>A bad day, over 1 in 1,000 failed:${[0.001, 0.01, 0.1].map((x) => `<i class="h" style="--h:${height(x)}">${+(x * 100).toFixed(1)}%</i>`).join('')}</span></p></figure>`
    + `<h3 class="upbad">${glue(badLine)}</h3>`
    + `<p class="close uphow">How it's counted: every request Cloudflare recorded for the public sites${mixed ? ` (before ${when(change)}, for our development sites too)` : ''}, where an answer in the 500s is a failure and a visitor who left before it isn't. If Cloudflare itself fails, requests may never be recorded.</p>`;
  return { html, slots };
}

/** Lets touch, mouse, keyboard and screen readers read a day: hover or drag across shows it, a tap or click keeps it, and
 * a range input under the marks takes the keys (a day left and right, a month up and down) and names the day it's on.
 * Only the readout's words and the ring change; nothing moves. */
function readDays(slots, through) {
  const grid = $('uptime').querySelector('.days'), out = $('upread');
  // Indexed by day, not by place: the rows run newest first.
  const cells = /** @type {HTMLElement[]} */ ([]);
  for (const c of grid.querySelectorAll('[data-i]')) cells[Number(c.dataset.i)] = c;
  const input = /** @type {HTMLInputElement} */ (grid.querySelector('input'));
  const say = (s) => {
    // At midnight the day that just ended is still the last one, read to its end.
    const when = s.today ? (s.date === through.slice(0, 10) ? `Today so far, to ${clock(through)} UTC` : `${day(s.date)}, to 24:00 UTC`) : dayYear(new Date(s.date));
    if (!s.t) return `<b>${when}: no data</b><span>Cloudflare has no record of this day, so it isn't counted.</span>`;
    if (!s.t.failed) return s.t.sampled > 1 ? `<b>${when}: no failure in Cloudflare's sample</b><span>About ${long(s.t.all)} requests</span>` : `<b>${when}: every request answered</b><span>${whole(s.t.all)} requests</span>`;
    const why = byKind(s.t).map((b) => `${b.label.toLowerCase()} (${Object.entries(b.codes).sort((x, y) => y[1] - x[1]).map(([c, n]) => `${c}: ${whole(n)}`).join(', ')})`).join('; ');
    return `<b>${when}: ${failedShare(s.t.rate, s.t)} failed</b><span>${capital(failedOf(s.t))} requests failed. Why: ${why}.</span>`;
  };
  let kept = slots.length - 1, shown = -1, picked = false;
  // The ring marks a day someone picked; the first readout, today, has none.
  const show = (i, ring = true) => {
    if (i === shown && cells[i].classList.contains('s') === ring) return;
    cells[shown]?.classList.remove('s');
    cells[i].classList.toggle('s', ring);
    out.innerHTML = say(slots[i]);
    shown = i;
  };
  const pick = (i) => {
    kept = i;
    picked = true;
    show(i);
    input.value = String(i);
    input.setAttribute('aria-valuetext', out.innerText.replace('\n', '. '));
  };
  const under = (e) => /** @type {HTMLElement | null} */ (document.elementFromPoint(e.clientX, e.clientY)?.closest('.days [data-i]'));
  grid.addEventListener('pointermove', (e) => { const c = under(e); if (c) show(Number(c.dataset.i)); });
  grid.addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse' && cells[shown].classList.contains('s')) pick(shown); });
  grid.addEventListener('pointercancel', () => show(kept, picked));
  grid.addEventListener('click', (e) => {
    const c = under(e);
    if (!c) return;
    pick(Number(c.dataset.i));
    input.focus({ preventScroll: true });
  });
  grid.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') show(kept, picked); });
  // Left, right, Home and End are the range's own; up and down move a month instead of a day.
  input.addEventListener('input', () => pick(Number(input.value)));
  input.addEventListener('keydown', (e) => {
    if (e.metaKey || e.altKey || e.ctrlKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    const [y, m, dd] = slots[kept].date.split('-').map(Number), k = e.key === 'ArrowUp' ? 1 : -1;
    const date = new Date(Date.UTC(y, m - 1 + k, Math.min(dd, new Date(Date.UTC(y, m + k, 0)).getUTCDate()))).toISOString().slice(0, 10);
    const to = slots.findIndex((s) => s.date === date);
    if (to >= 0) pick(to);
  });
  show(kept, false);
  input.setAttribute('aria-valuetext', out.innerText.replace('\n', '. '));
}

/** How fast: a typical day of each week since the answer times were first counted. */
function speed(d, s, from, title) {
  const cols = weeks(weekly(d.full, (x) => x.origin?.p50, from)), p95 = weekly(d.full, (x) => x.origin?.p95, from);
  cols.forEach((w, i) => { w.over = p95[i].v; });
  return `<div><h2>${glue(`Half the answers in under ${Math.round(s.up.p50)} ms`)}</h2><p class="sub">How long Bitview's servers took on the requests Cloudflare passed on, in the last 24 hours; 95% in under ${Math.round(s.up.p95)} ms. Below, a typical day of each week since they were first counted. The checks behind “${title}” open from the top of the page.</p></div>`
    + columns({ cols, unit: 10, c: 'var(--ink)', per: [4, 3], top: (v) => `${Math.round(v)} ms`, say: `${unit('10 ms. Filled, half the answers took less; with the outlined ones, 95% did.')}${change(from)}` });
}

/** Every other breakdown, compact: a heading and one wrapped line of its biggest shares. */
function rest(s) {
  const tally = BREAKDOWNS.map(([f, t]) => {
    const list = sum(s.month, f), all = list.reduce((a, [, v]) => a + v, 0);
    const label = f === 'colos' || f === 'status' ? (k) => k : words;
    const items = all ? head(list, 6).map(([k, v], i, a) => `<span>${i === a.length - 1 && a.length < list.length ? k : label(k)} <b>${share(v / all)}</b></span>`).join(' ') : 'None in these 30 days.';
    return `<div><h3>${t}, ${list.length}</h3><p>${items}</p></div>`;
  }).join('');
  return `<h2>${glue('Everything else we count')}</h2><p class="sub">Every other breakdown Cloudflare gives for the three public hosts, as shares of the same 30 days. Shares from sampled data are estimates.</p><div class="tally num">${tally}</div>`;
}

/** How we count: one square for each kind of record Cloudflare offers, the withheld ones, and the Dec 3 check. */
function how(d) {
  const n = sieve(d.marks);
  const ORDER = ['published', 'grouped', 'withheld', 'unread'], cls = { published: 'p', grouped: 'g', withheld: 'w', unread: '' };
  const grid = [...d.marks].sort((a, b) => ORDER.indexOf(a[1].mark) - ORDER.indexOf(b[1].mark)).map(([f, x]) => `<i class="${cls[x.mark]}" title="${f}"></i>`).join('');
  const key = [['--c:var(--ink)', n.published, 'published as counts'], ['--c:var(--grouped)', n.grouped, 'reduced, then counted'], ['--s:inset 0 0 0 1.5px var(--ink)', n.withheld, 'could single someone out'], ['--s:inset 0 0 0 1px var(--line)', n.unread, 'never read either']].map(([v, k, w]) => `<span style="${v}"><b>${k}</b> ${w}</span>`).join('');
  const sample = d.days.find((x) => x.date === CHECK.date).sampleInterval;
  const cf = [
    ['Exact, the whole zone', CHECK.exact, ''],
    ['Sampled, the whole zone', CHECK.sampledZone, `The sample overstates by ${((CHECK.sampledZone / CHECK.exact - 1) * 100).toFixed(2)}%.`],
    ['Sampled, the three public hosts: this page', CHECK.page, `The host filter removes ${((1 - CHECK.page / CHECK.sampledZone) * 100).toFixed(1)}%: development hosts and the servers' own names. Cloudflare sampled 1 in ${sample} of that day's requests.`],
  ].map(([k, v, w]) => `<div><span>${k}</span><b>${whole(v)}</b>${w ? `<small>${w}</small>` : ''}</div>`).join('');
  const held = d.inv.policy.filter((p) => p.mark === 'not published' && p.what !== 'Everything else').map((p) => `<div><b>${p.what}</b><span>${p.how} Cloudflare keeps it ${p.kept}.</span></div>`).join('');
  return `<div><h2>${glue(`How we count: ${n.published} of ${whole(n.all)} records, as counts`)}</h2>`
    + `<p class="sub">One square for each kind of record Cloudflare offers about the requests it answers for Bitview. We publish the ${n.published} filled ones, only as counts per hour or day, and reduce ${n.grouped} more before counting. The outlined ones could single someone out; nothing of ours reads them or the rest.</p>`
    + `<div class="sieve" role="img" aria-label="${n.all} kinds of record, one square each">${grid}</div><div class="skey">${key}</div>`
    + `<h3 style="margin-top:32px">${day(CHECK.date)}, checked against Cloudflare</h3><div class="cf num">${cf}</div></div>`
    + `<div class="held">${held}</div>`;
}

// ---------------------------------------------------------------- the page
const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
try {
  const d = await load(), s = stats(d), from = changeDay(d.days), checked = status(s, d), said = thirty(s);
  $('hero').innerHTML = hero(d);
  $('traffic').innerHTML = traffic(d, from);
  $('uses').innerHTML = said.uses;
  $('who').innerHTML = said.who;
  $('where').innerHTML = said.where;
  const up = uptime(d);
  $('uptime').innerHTML = up.html;
  readDays(up.slots, d.now.through);
  $('up').innerHTML = speed(d, s, from, checked.title);
  $('rest').innerHTML = rest(s);
  $('how').innerHTML = how(d);
  $('foot').innerHTML = `Counts from Cloudflare for bitview.space, mcp.bitview.space and stats.bitview.space, pulled every hour, last at ${clock(d.now.pulled)} UTC. Data, script and every field: <a href="https://github.com/bitcoinresearchkit/stats">github.com/bitcoinresearchkit/stats</a>.`;
  // The fonts swap in before anything shows, so nothing moves after it does.
  await document.fonts.ready;
} catch (e) {
  $('status').hidden = true;
  $('hero').innerHTML = `<h1>The counts didn't load</h1><p class="close">${e instanceof Error ? e.message : String(e)}. Reload to try again; the data is also at <a href="https://github.com/bitcoinresearchkit/stats">github.com/bitcoinresearchkit/stats</a>.</p>`;
  throw e;
} finally {
  document.documentElement.classList.remove('loading');
}
