// @ts-check
// Round 4's shared parts (G Layers, H Block): number formats and the sections below the signature, which every
// direction keeps (decided: every count stays) and styles its own way.
import { fmt, country, sum, sieve, BREAKDOWNS } from './data.js';

const compact = new Intl.NumberFormat('en', { notation: 'compact', minimumSignificantDigits: 3, maximumSignificantDigits: 3 }).format;
const big = new Intl.NumberFormat('en', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 }).format;
const small = new Intl.NumberFormat('en', { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format;
export const count = compact;
/** One rule for every share: one decimal from 1%, two below it. */
export const share = (/** @type {number} */ x) => (x < 0.0001 ? '<0.01%' : x < 0.01 ? small(x) : big(x));
export const day = (/** @type {string} */ iso) => fmt.day(new Date(iso));
const words = (k) => (k ? k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()) : 'Not a verified bot');

/** The first `n` rows, then the rest as one "N more" row. */
export const head = (list, n) => (list.length > n + 1 ? [...list.slice(0, n), [`${list.length - n} more`, list.slice(n).reduce((a, [, v]) => a + v, 0)]] : list);

/**
 * Ranked rows, each with a mark whose area is its count against the first row's (`--r` is the side's ratio).
 * @param {[string, number, string?][]} rows label, count, class
 * @param {number} total what the share is of
 */
export function rows(rows, total) {
  const top = rows[0]?.[1] ?? 1;
  return rows.map(([k, n, c]) => `<li class="${c ?? ''}"><i style="--r:${Math.sqrt(n / top).toFixed(4)}"></i><span>${k}</span><b>${compact(n)}</b><span>${share(n / total)}</span></li>`).join('');
}

/** The bots Cloudflare verifies, by kind, over the 30 days, AI kinds marked. */
export const botRows = (s) => rows(head(s.bots.list, 8).map(([k, v]) => [k, v, k.startsWith('AI') ? 'ai' : '']), s.bots.all);

/** Requests by country over the 30 days. */
export function countryRows(s) {
  const all = s.countries.reduce((a, [, v]) => a + v, 0);
  return { all, html: rows(head(s.countries, 7).map(([k, v]) => [/^\d+ more$/.test(k) ? k : country(k), v]), all) };
}

/** Up and fast: the last 24 hours against the 7 days before; each check says whether it needs a look. */
export function checks(s, d) {
  const fine = new Intl.NumberFormat('en', { style: 'percent', maximumSignificantDigits: 2 }).format;
  const age = (Date.now() - Date.parse(d.now.pulled)) / 36e5;
  const list = [
    ['Servers answering', `${s.up.servers}`, s.up.servers < 2],
    ['Half the answers took less than', `${s.up.p50} ms`, false],
    ['95% took less than', `${s.up.p95} ms, usually ${s.up.p95week} ms`, s.up.p95 > 1000 && s.up.p95 > 2 * s.up.p95week],
    ['Server errors', `${fine(s.up.errors)}, usually ${fine(s.up.errorsWeek)}`, s.up.errors > 0.005 && s.up.errors > 3 * s.up.errorsWeek],
    ['Answered fine or redirected', share(s.up.ok), s.up.ok < 0.9],
    ['Last count', age < 1 ? 'on time' : `${Math.floor(age)} h ago`, age > 3],
  ];
  const offs = list.filter((c) => c[2]).length;
  return {
    title: offs ? `${offs} thing${offs > 1 ? 's' : ''} to look at` : `Up, and half the answers in under ${s.up.p50} ms`,
    sub: `The last 24 hours to ${fmt.clock(new Date(d.now.through))} UTC (${compact(s.up.requests)} requests), against the 7 days before. Times are how long Bitview's servers took on the requests Cloudflare passed on.`,
    html: list.map(([l, v, off]) => `<div class="${off ? 'off' : ''}"><span>${l}</span><span>${v}</span></div>`).join(''),
  };
}

/** Every other breakdown, compact: a heading and one wrapped line of its biggest shares. */
export function tally(s) {
  return BREAKDOWNS.map(([f, t]) => {
    const list = sum(s.month, f), total = list.reduce((a, [, v]) => a + v, 0);
    const label = f === 'colos' || f === 'status' ? (k) => k : words;
    const items = total ? head(list, 6).map(([k, v], i, a) => `<span>${i === a.length - 1 && a.length < list.length ? k : label(k)} <b>${share(v / total)}</b></span>`).join(' ') : 'None in these 30 days.';
    return `<div><h3>${t}, ${list.length}</h3><p>${items}</p></div>`;
  }).join('');
}

/** What we read and publish: the sieve's numbers and the withheld records, plainly. */
export function method(d) {
  const n = sieve(d.marks);
  return {
    n,
    held: d.inv.policy.filter((p) => p.mark === 'not published' && p.what !== 'Everything else').map((p) => `<div><b>${p.what}</b><span>${p.how} Cloudflare keeps it ${p.kept}.</span></div>`).join(''),
    foot: `Counts from Cloudflare for bitview.space, mcp.bitview.space and stats.bitview.space, pulled every hour, last at ${fmt.clock(new Date(d.now.pulled))} UTC. Data, script and every field: <a href="https://github.com/bitcoinresearchkit/stats">github.com/bitcoinresearchkit/stats</a>.`,
  };
}

/** Cloudflare's own figures for Dec 3, read through its API on 12-04 (log.md, "Cloudflare check"): the page's count against them. */
export const CHECK = { date: '2026-12-03', exact: 5611441, sampledZone: 5640782, page: 5188839 };
