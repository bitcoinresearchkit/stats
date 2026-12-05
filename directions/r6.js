// @ts-check
// Round 6, shared by F (squares all the way) and T (one chart, then a table): the change of count on the day pull.py
// began counting the public hosts alone, typical days per month or week on each side of it, the chart form, the
// header's status, the hero, and the sections both keep below.
import { fmt, median, sieve, country } from './data.js';
import { checks, tally, method, CHECK } from './r4.js';

/** Glues each short word and number to the next word, and the last two words together, so no heading line ends on
 * "a" or "as" and none is one word alone. */
export const glue = (/** @type {string} */ text) => text.replace(/(?<=(?:^|\s)(?:a|an|the|of|to|in|on|at|by|as|for|and|or|than|from|[\d.,%×]+))\s/gi, ' ').replace(/\s(?=\S+$)/, ' ');

/** The first day counted for the public hosts alone; every day before it counts the whole zone (pull.py, header). */
export const changeDay = (/** @type {any[]} */ days) => days.find((x) => x.hosts)?.date;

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
/** A typical day of each month with 10 days or more. */
export const monthly = (days, read, from) => typical(days, read, from, (date) => date.slice(0, 7), 10);
/** A typical day of each week with 4 days or more, the weeks counted from the change so none straddles it. */
export const weekly = (days, read, from) => typical(days, read, from, (date) => Math.floor((Date.parse(date) - Date.parse(from)) / 6048e5), 4);

/** The smallest of 1, 2, 2.5 and 5 times a power of ten that keeps the biggest value within `most` squares. */
export function unitFor(max, most) {
  const x = max / most, p = 10 ** Math.floor(Math.log10(x));
  return p * [1, 2, 2.5, 5, 10].find((m) => m * p >= x);
}

const MONTH = new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' }).format;
/** Month columns' labels: every month on desktop, every third on the phone counted back from the last, each width's
 * first label of a year with the year under it. */
export function months(list) {
  const n = list.length, onPhone = (i) => n <= 8 || (n - 1 - i) % 3 === 0;
  let lp = '', ld = '';
  return list.map((m, i) => {
    const year = String(m.key).slice(0, 4), yp = onPhone(i) && year !== lp, yd = year !== ld;
    if (onPhone(i)) lp = year;
    ld = year;
    return { ...m, label: MONTH(new Date(`${m.key}-15`)), year, yp, yd, np: !onPhone(i) };
  });
}
/** Week columns' labels: the first day each one holds. */
export const weeks = (list) => list.map((w) => ({ ...w, label: fmt.day(new Date(w.first)) }));

/** The same month a year before the last column's, or the first column when the history is shorter. */
export function yearAgo(cols) {
  const last = cols.at(-1), y = `${Number(String(last.key).slice(0, 4)) - 1}${String(last.key).slice(4)}`;
  return cols.find((c) => c.key === y) ?? cols[0];
}
/** "15 times", or "At least 18 times" when the last column counts the public sites alone and the year-ago one all of
 * them (the public sites are part of all of them, day by day, so their median can only be lower). */
export function times(cols) {
  const last = cols.at(-1), ago = yearAgo(cols), r = last.v / ago.v;
  return last.run === ago.run ? `${Math.round(r)} times` : `at least ${Math.floor(r)} times`;
}

/**
 * Columns of squares, one for every `unit` (rounded, one at least above 0), bottoms aligned, with the value written over
 * the first column and the last of each run. `over` draws outlined squares on top, up to that value. A chart whose
 * columns cross the change gets a gap with a hairline there and draws the earlier run paler. The words `say` sit above
 * the first `k` share of columns, [phone, desktop]; 0 puts them above all of them.
 * @param {{cols: any[], unit: number, say: string, c: string, per: [number, number], k?: [number, number],
 *   top: (v: number) => string}} o
 */
export function columns(o) {
  const n = o.cols.length, at = o.cols.findIndex((c) => c.run === 1), split = at > 0;
  const tracks = split ? `repeat(${at}, minmax(0, 1fr)) var(--brk) repeat(${n - at}, minmax(0, 1fr))` : `repeat(${n}, minmax(0, 1fr))`;
  const [kp, kd] = (o.k ?? [0, 0]).map((r) => (r ? Math.round(n * r) : n));
  const shown = new Set([0, n - 1, at - 1]);
  const squares = (v) => (v > 0 ? Math.max(1, Math.round(v / o.unit)) : 0);
  const under = (i) => [i < kp && 'u-p', i < kd && 'u-d'];
  const html = o.cols.map((c, i) => {
    const filled = squares(c.v), open = c.over == null ? 0 : Math.max(0, squares(c.over) - filled);
    const year = c.yp || c.yd ? `<span class="y${c.yp ? ' yp' : ''}${c.yd ? ' yd' : ''}">${c.year}</span>` : '';
    const cls = ['c', `r${c.run}`, ...under(i), c.np && 'np'].filter(Boolean).join(' ');
    return `<div class="${cls}" aria-hidden="true"><b>${shown.has(i) ? o.top(c.v) : ''}</b><span>${'<i></i>'.repeat(filled)}${'<i class="o"></i>'.repeat(open)}</span><small>${c.label}${year}</small></div>`;
  });
  if (split) html.splice(at, 0, `<em class="${['brk', ...under(at)].filter(Boolean).join(' ')}" aria-hidden="true"></em>`);
  const over = (k) => k + (split && at < k ? 1 : 0);
  return `<figure class="cols num${split ? ' split' : ''}" style="--tracks:${tracks};--kp:${over(kp)};--kd:${over(kd)};--pp:${o.per[0]};--pd:${o.per[1]};--c:${o.c}"><div class="say">${o.say}</div>${html.join('')}</figure>`;
}

/** The key of a chart that crosses the change: which run counts what. */
export const runs = (from) => `<ul class="runs"><li><i></i>Until ${fmt.day(new Date(Date.parse(from) - 864e5))}, all of Bitview's sites, development ones included</li><li><i></i>From ${fmt.day(new Date(from))}, the public sites alone</li></ul>`;

/** The header's status: one line, closed until asked, never opened by the page itself. */
export function status(s, d) {
  const up = checks(s, d), button = document.getElementById('status'), panel = document.getElementById('checks');
  button.textContent = up.title;
  button.classList.toggle('off', up.off > 0);
  panel.innerHTML = `<p>${up.sub}</p>${up.html}`;
  button.addEventListener('click', () => {
    const open = button.getAttribute('aria-expanded') !== 'true';
    button.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
  });
  return up;
}

/** The hero: distinct IP addresses on a typical day of each month, the one count with one scope all year. */
export function hero(d) {
  const cols = months(monthly(d.full, (x) => x.uniques));
  const unit = unitFor(Math.max(...cols.map((c) => c.v)), 45);
  const say = `<h1><span class="x">${times(cols).replace(' times', '×')}</span> ${glue('as many different IP addresses a day as a year ago')}</h1>`
    + `<p class="unit"><i></i><span>${fmt.whole(unit)} different IP addresses on a typical day of the month (its median)</span></p>`
    + `<p class="sr">${cols.map((c) => `${fmt.month(String(c.key))}: ${fmt.whole(c.v)}`).join(', ')}.</p>`;
  return columns({ cols, unit, say, c: 'var(--count)', per: [2, 3], k: [0.77, 0.62], top: fmt.whole })
    + `<p class="close">Cloudflare counts them across all of Bitview's sites, development ones included. We receive only that count and keep no address. One person can use several addresses, and many people can share one.</p>`;
}

/** The three kinds of request, each with its label and colour. */
export const KINDS = { API: ['API calls', 'var(--count)'], Pages: ['Pages opened', 'var(--page)'], MCP: ['AI agents, over MCP', 'var(--ai)'] };

/** Each section's finding, one sentence, the same in every version. */
export function findings(s, requests) {
  const places = s.countries.reduce((a, [, v]) => a + v, 0), first = country(s.countries[0][0]);
  const use = s.uses[0].use.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase());
  const said = times(requests);
  return {
    requests: `${said[0].toUpperCase()}${said.slice(1)} as many requests as a year ago`,
    uses: `${Math.round((s.uses[0].n / s.routedAll) * 100)}% of all requests ${use}`,
    who: `AI crawlers outread search engines ${(s.bots.ai[0][1] / s.bots.search).toFixed(1)} to 1`,
    where: `${Math.round((s.countries[0][1] / places) * 100)}% from ${/^United|Netherlands/.test(first) ? 'the ' : ''}${first}`,
    up: `Half the answers in under ${Math.round(s.up.p50)} ms`,
    places,
  };
}

/** Every other breakdown, compact. */
export const rest = (s) => `<h2>${glue('Everything else we count')}</h2><p class="sub">Every other breakdown Cloudflare gives for the three public hosts, as shares of the same 30 days. Shares from sampled data are estimates.</p><div class="tally num">${tally(s)}</div>`;

/** How we count: one square for each kind of record Cloudflare offers, the withheld ones, and the Dec 3 check. */
export function how(d) {
  const n = sieve(d.marks), m = method(d);
  const ORDER = ['published', 'grouped', 'withheld', 'unread'], cls = { published: 'p', grouped: 'g', withheld: 'w', unread: '' };
  const grid = [...d.marks].sort((a, b) => ORDER.indexOf(a[1].mark) - ORDER.indexOf(b[1].mark)).map(([f, x]) => `<i class="${cls[x.mark]}" title="${f}"></i>`).join('');
  const key = [['--c:var(--ink)', n.published, 'published as counts'], ['--c:oklch(20% 0.02 265 / 0.4)', n.grouped, 'reduced, then counted'], ['--s:inset 0 0 0 1.5px var(--ink)', n.withheld, 'could single someone out'], ['--s:inset 0 0 0 1px var(--line)', n.unread, 'never read either']].map(([v, k, w]) => `<span style="${v}"><b>${k}</b> ${w}</span>`).join('');
  const sample = d.days.find((x) => x.date === CHECK.date).sampleInterval;
  const cf = [
    ['Exact, the whole zone', CHECK.exact, ''],
    ['Sampled, the whole zone', CHECK.sampledZone, `The sample overstates by ${((CHECK.sampledZone / CHECK.exact - 1) * 100).toFixed(2)}%.`],
    ['Sampled, the three public hosts: this page', CHECK.page, `The host filter removes ${((1 - CHECK.page / CHECK.sampledZone) * 100).toFixed(1)}%: development hosts and the servers' own names. Cloudflare sampled 1 in ${sample} of that day's requests.`],
  ].map(([k, v, w]) => `<div><span>${k}</span><b>${fmt.whole(v)}</b>${w ? `<small>${w}</small>` : ''}</div>`).join('');
  return `<div><h2>${glue(`How we count: ${n.published} of ${fmt.whole(n.all)} records, as counts`)}</h2>`
    + `<p class="sub">One square for each kind of record Cloudflare offers about the requests it answers for Bitview. We publish the ${n.published} filled ones, only as counts per hour or day, and reduce ${n.grouped} more before counting. The outlined ones could single someone out; nothing of ours reads them or the rest.</p>`
    + `<div class="sieve" role="img" aria-label="${n.all} kinds of record, one square each">${grid}</div><div class="skey">${key}</div>`
    + `<h3 style="margin-top:32px">${fmt.day(new Date(CHECK.date))}, checked against Cloudflare</h3><div class="cf num">${cf}</div></div>`
    + `<div class="held">${m.held}</div>`;
}
export const foot = (d) => method(d).foot;
