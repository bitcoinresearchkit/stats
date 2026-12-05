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

const fine = new Intl.NumberFormat('en', { style: 'percent', maximumSignificantDigits: 2 }).format;
const total = (hs, f) => hs.reduce((a, h) => a + (f(h) ?? 0), 0);
const mean = (hs, f) => { const v = hs.map(f).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
/** Requests answered with a status matching `test`, out of all, over hours. */
const statusShare = (hs, test) => {
  const all = total(hs, (h) => Object.values(h.status ?? {}).reduce((a, v) => a + v, 0));
  return all ? total(hs, (h) => Object.entries(h.status ?? {}).reduce((a, [k, v]) => a + (test(k) ? v : 0), 0)) / all : null;
};
/** Cloudflare's codes for not reaching Bitview's servers: bad gateway, gateway timeout and its own 52x. */
const unreachable = (k) => k === '502' || k === '504' || /^52\d$/.test(k);
/**
 * The live page's checks: off when the value passes `limit` and, with `times`, that many times its usual level (the
 * 7 days before); `low` checks are off below either.
 * @type {[string, (hs: any[]) => number | null, (n: number) => string, number, number, boolean, string][]}
 */
const CHECKS = [
  ["Couldn't reach Bitview", (hs) => statusShare(hs, unreachable), fine, 0.002, 3, false, 'Off above 0.2% and 3\u00d7 usual'],
  ['Server errors (5xx)', (hs) => statusShare(hs, (k) => k[0] === '5'), fine, 0.005, 3, false, 'Off above 0.5% and 3\u00d7 usual'],
  ['Client errors (4xx)', (hs) => statusShare(hs, (k) => k[0] === '4'), share, 0.1, 2, false, 'Mostly scanners; off above 10% and 2\u00d7 usual'],
  ['95% of answers took less than', (hs) => mean(hs, (h) => h.origin?.p95), (n) => `${Math.round(n)} ms`, 1000, 2, false, 'Off above 1 s and 2\u00d7 usual'],
  ['Firewall events a day', (hs) => (hs.length ? (total(hs, (h) => h.firewall) / hs.length) * 24 : null), (n) => compact(Math.round(n)), 1000, 5, false, 'Off above 1,000 and 5\u00d7 usual'],
  ['Served from cache', (hs) => { const r = total(hs, (h) => h.requests); return r ? total(hs, (h) => h.cachedRequests) / r : null; }, share, 0.05, 0.5, true, 'Off below 5% or half its usual'],
];

/**
 * Is it up: each check over the last 24 hours against the 7 days before, the servers behind the public hosts, and
 * how old the last pull is.
 */
export function checks(s, d) {
  const end = Date.parse(d.now.through), H = 36e5;
  const recent = d.hours.filter((h) => h.t >= end - 24 * H && h.t < end), before = d.hours.filter((h) => h.t >= end - 192 * H && h.t < end - 24 * H);
  const age = (Date.now() - Date.parse(d.now.pulled)) / H;
  const rows = CHECKS.map(([label, read, f, limit, times, low, rule]) => {
    const v = read(recent), usual = read(before);
    // Past its usual level; with no usual to compare, the limit alone decides.
    const past = low ? usual != null && v < usual * times : usual == null || v > usual * times;
    return [label, v == null ? 'none' : f(v), usual == null ? '' : `usual ${f(usual)}`, v != null && (low ? v < limit || past : v > limit && past), rule];
  });
  const serving = d.now.tunnels.filter((t) => t.public);
  rows.unshift(['Servers behind Bitview', `${s.up.servers} healthy`, '', s.up.servers < 2 || serving.some((t) => t.status !== 'healthy'), 'Off below two, or when one is unhealthy']);
  rows.push(['This page', age < 1 ? 'On time' : `${Math.floor(age)} h old`, `pulled hourly, last at ${fmt.clock(new Date(d.now.pulled))} UTC`, age > 3, 'Off when the last pull is over 3 hours old']);
  const off = rows.filter((r) => r[3]).length;
  return {
    off,
    title: off ? `${off} thing${off > 1 ? 's' : ''} to look at` : 'All fine',
    sub: `The last 24 hours to ${fmt.clock(new Date(d.now.through))} UTC against the 7 days before, for the three public hosts.`,
    html: rows.map(([label, v, usual, isOff, rule]) => `<div class="${isOff ? 'off' : ''}"><span>${label}<small>${rule}</small></span><span>${v}${usual ? `<small>${usual}</small>` : ''}</span></div>`).join(''),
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
