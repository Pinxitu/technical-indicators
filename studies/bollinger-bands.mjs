// Study: what happened after a daily close outside the Bollinger Bands (20, 2)
// and after a squeeze?
// https://tradingcompendium.com/en/technical-indicators/bollinger-bands
//
// Usage: node bollinger-bands.mjs              (downloads the data and computes)
//        node bollinger-bands.mjs --cache DIR  (keeps / reuses the downloads)
//
// Reproducible: definitions fixed beforehand, fixed random seed, no optimised
// parameters, no dependencies (Node >= 20).
//
// Data (downloaded from the source, never redistributed here):
//  - Kenneth R. French Data Library: summary statistics, charts and figures are
//    allowed; redistributing the data is not. Only aggregated results are saved.
//  - European Central Bank, euro foreign exchange reference rates.
//  - Binance, public daily klines API.
//
// Definitions (daily closes; the bands use the population standard deviation):
//  - belowLower: first close under the lower band (previous close not under it).
//  - backInside: first close back above the lower band.
//  - aboveUpper: first close over the upper band.
//  - lowerAndRsi: first close with both close < lower band and RSI(14) < 30.
//  - squeeze: BandWidth at its lowest in 125 sessions (about six months), with
//    no such low in the 20 sessions before.
//
// p values are rounded to three decimals, with 0.001 as the floor.
// Historical description, not trading advice. No costs are included.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'

const BB = 20, K = 2, LOOKBACK = 125, PERIOD = 14, HORIZONS = [5, 10, 20, 60], MAIN = 20, SMA = 200, SHIFTS = 5000
const END = '2026-10-30' // last day in the French library when the study was run
const FRENCH = 'https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/ftp'
const OUT_JSON = 'src/content/studies/bollinger-bands.json'
const OUT_CSV = 'public/data/studies/bollinger-bands.csv'

const cacheArg = process.argv.indexOf('--cache')
const CACHE = cacheArg > 0 ? process.argv[cacheArg + 1] : mkdtempSync(join(tmpdir(), 'bb-'))
mkdirSync(CACHE, { recursive: true })

async function download(url, name) {
  const file = join(CACHE, name)
  if (!existsSync(file)) {
    const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' } })
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
    writeFileSync(file, Buffer.from(await res.arrayBuffer()))
  }
  return file
}
/** Text of the first file in a ZIP (sizes read from the central directory). */
function unzipText(file) {
  const b = readFileSync(file), c = b.indexOf(Buffer.from('PK\x01\x02', 'latin1'), Math.max(0, b.length - 65536))
  if (c < 0) throw new Error(`${file}: not a ZIP file`)
  const method = b.readUInt16LE(c + 10), size = b.readUInt32LE(c + 20), local = b.readUInt32LE(c + 42)
  const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28)
  const raw = b.subarray(start, start + size)
  return (method === 8 ? inflateRawSync(raw) : raw).toString('latin1')
}

// ── Series ────────────────────────────────────────────────────────────────
/** Turns daily % returns into a total-return index. */
function toIndex(rows) {
  let v = 100
  return rows.map(([date, r]) => ({ date, close: (v *= 1 + r / 100) }))
}
async function frenchTable(name) {
  const lines = unzipText(await download(`${FRENCH}/${name}_CSV.zip`, `${name}_CSV.zip`)).split(/\r?\n/)
  const start = lines.findIndex((l) => /^\s*,/.test(l)) // first table = value-weighted
  const cols = lines[start].split(',').slice(1).map((s) => s.trim())
  const rows = []
  for (const l of lines.slice(start + 1)) {
    const c = l.split(',').map((s) => s.trim())
    if (!/^\d{8}$/.test(c[0])) break
    rows.push([`${c[0].slice(0, 4)}-${c[0].slice(4, 6)}-${c[0].slice(6)}`, ...c.slice(1).map(Number)])
  }
  return { cols, rows }
}
async function frenchMarket(name) {
  const { cols, rows } = await frenchTable(name)
  const m = cols.indexOf('Mkt-RF') + 1, rf = cols.indexOf('RF') + 1
  return toIndex(rows.filter((r) => r[m] > -99).map((r) => [r[0], r[m] + r[rf]]))
}
async function loadSeries() {
  const out = []
  const add = (group, id, candles) => out.push({ group, id, candles: candles.filter((c) => c.date <= END) })
  add('us', 'us-market', await frenchMarket('F-F_Research_Data_Factors_daily'))
  const ind = await frenchTable('12_Industry_Portfolios_daily')
  ind.cols.forEach((c, i) => add('industries', `us-${c.toLowerCase()}`, toIndex(ind.rows.filter((r) => r[i + 1] > -99).map((r) => [r[0], r[i + 1]]))))
  add('regions', 'europe', await frenchMarket('Europe_3_Factors_Daily'))
  add('regions', 'japan', await frenchMarket('Japan_3_Factors_Daily'))
  add('regions', 'asia-pacific-ex-japan', await frenchMarket('Asia_Pacific_ex_Japan_3_Factors_Daily'))

  const ecb = unzipText(await download('https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.zip', 'ecb.zip')).trim().split(/\r?\n/)
  const head = ecb[0].split(',').map((s) => s.trim())
  const fx = ecb.slice(1).map((l) => l.split(',')).reverse()
  const per = (r, k) => Number(r[head.indexOf(k)])
  const pair = (id, f) => add('fx', id, fx.map((r) => ({ date: r[0], close: f(r) })).filter((c) => Number.isFinite(c.close)))
  pair('eurusd', (r) => per(r, 'USD'))
  pair('gbpusd', (r) => per(r, 'USD') / per(r, 'GBP'))
  pair('audusd', (r) => per(r, 'USD') / per(r, 'AUD'))
  pair('usdjpy', (r) => per(r, 'JPY') / per(r, 'USD'))
  pair('usdchf', (r) => per(r, 'CHF') / per(r, 'USD'))
  pair('usdcad', (r) => per(r, 'CAD') / per(r, 'USD'))

  for (const sym of ['BTCUSDT', 'ETHUSDT']) {
    const file = join(CACHE, `${sym}.json`)
    if (!existsSync(file)) {
      const all = []
      for (let from = 0; ; ) {
        const res = await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${sym}&interval=1d&limit=1000&startTime=${from}`)
        if (!res.ok) throw new Error(`${sym}: HTTP ${res.status}`)
        const k = await res.json()
        all.push(...k.map((r) => [new Date(r[0]).toISOString().slice(0, 10), Number(r[4])]))
        if (k.length < 1000) break
        from = k.at(-1)[0] + 1
      }
      writeFileSync(file, JSON.stringify(all))
    }
    add('crypto', sym.toLowerCase(), JSON.parse(readFileSync(file, 'utf8')).map(([date, close]) => ({ date, close })))
  }
  return out
}

// ── Indicators ───────────────────────────────────────────────────────────
export function wilderRsi(close, n = PERIOD) {
  const out = new Array(close.length).fill(NaN)
  let g = 0, l = 0
  for (let i = 1; i < close.length; i++) {
    const d = close[i] - close[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0)
    if (i <= n) { g += up / n; l += dn / n } else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n }
    if (i >= n) out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l)
  }
  return out
}
function sma(close, n) {
  const out = new Array(close.length).fill(NaN)
  let s = 0
  for (let i = 0; i < close.length; i++) { s += close[i]; if (i >= n) s -= close[i - n]; if (i >= n - 1) out[i] = s / n }
  return out
}
/** Bollinger Bands with the population standard deviation (divides by n). */
export function bollinger(close, n = BB, k = K) {
  const mid = sma(close, n), lower = new Array(close.length).fill(NaN), upper = [...lower], width = [...lower]
  for (let i = n - 1; i < close.length; i++) {
    let v = 0
    for (let j = i - n + 1; j <= i; j++) v += (close[j] - mid[i]) ** 2
    const sd = Math.sqrt(v / n)
    lower[i] = mid[i] - k * sd; upper[i] = mid[i] + k * sd; width[i] = (upper[i] - lower[i]) / mid[i]
  }
  return { mid, lower, upper, width }
}

// ── Statistics ───────────────────────────────────────────────────────────
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length
const quantile = (a, q) => { const s = [...a].sort((x, y) => x - y), p = (s.length - 1) * q, i = Math.floor(p); return s[i] + (s[Math.min(i + 1, s.length - 1)] - s[i]) * (p - i) }
const up = (a) => a.filter((x) => x > 0).length / a.length
const pct = (x, d = 2) => Number((100 * x).toFixed(d))
let seed = 20261225
const rand = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }

const isLow = (s, i) => s.close[i] < s.bb.lower[i]
const isBoth = (s, i) => isLow(s, i) && s.rsi[i] < 30
const EVENTS = {
  belowLower: (s, i) => isLow(s, i) && !isLow(s, i - 1),
  backInside: (s, i) => !isLow(s, i) && isLow(s, i - 1),
  aboveUpper: (s, i) => s.close[i] > s.bb.upper[i] && !(s.close[i - 1] > s.bb.upper[i - 1]),
  lowerAndRsi: (s, i) => isBoth(s, i) && !isBoth(s, i - 1),
}

function prepare(s) {
  const close = s.candles.map((c) => c.close), rsi = wilderRsi(close), ma = sma(close, SMA), bb = bollinger(close)
  // Six-month lows of BandWidth, then only the first one of each cluster.
  const low = close.map((_, i) => i >= BB - 1 + LOOKBACK - 1 && bb.width[i] <= Math.min(...bb.width.slice(i - LOOKBACK + 1, i + 1)))
  const squeeze = low.map((x, i) => x && !low.slice(Math.max(0, i - 20), i).some(Boolean))
  // Everything starts where the 200-session average exists, so signals and
  // baseline come from exactly the same stretch of history.
  return { ...s, close, rsi, rsi2: wilderRsi(close, 2), ma, bb, squeeze, from: SMA }
}
const fwd = (s, i, h) => s.close[i + h] / s.close[i] - 1
const absMove = (s, i, h) => Math.abs(fwd(s, i, h))
/** Annualised volatility (252 sessions) of the daily returns in (a, b]. */
function vol(s, a, b) {
  const r = []
  for (let i = a + 1; i <= b; i++) r.push(Math.log(s.close[i] / s.close[i - 1]))
  const m = mean(r)
  return Math.sqrt((252 * r.reduce((t, x) => t + (x - m) ** 2, 0)) / r.length)
}
const nextVol = (s, i, h) => vol(s, i, i + h)

function collect(list, h, pick, val = fwd) {
  const rows = []
  for (const s of list) for (let i = s.from; i + h < s.close.length; i++) if (pick(s, i)) rows.push(val(s, i, h))
  return rows
}
function summarise(list, h, pick) {
  const rows = collect(list, h, pick)
  if (!rows.length) return null
  return { n: rows.length, up: pct(up(rows), 1), mean: pct(mean(rows)), median: pct(quantile(rows, 0.5)), p10: pct(quantile(rows, 0.1), 1), p90: pct(quantile(rows, 0.9), 1), worst: pct(quantile(rows, 0), 1) }
}

/**
 * Circular-shift test: all signals of a group are moved by the same random
 * number of sessions and the mean is recomputed. It keeps the clustering of the
 * signals in time and across series, which a t-test would ignore.
 */
function shiftTest(list, h, pick, val = fwd) {
  const prep = list.map((s) => {
    const len = s.close.length - h - s.from, r = new Float64Array(len), ev = []
    for (let k = 0; k < len; k++) { r[k] = val(s, s.from + k, h); if (pick(s, s.from + k)) ev.push(k) }
    return { len, r, ev }
  })
  const n = prep.reduce((a, p) => a + p.ev.length, 0)
  const base = prep.reduce((a, p) => a + p.ev.length * mean([...p.r]), 0) / n
  const stat = (u) => prep.reduce((a, p) => { const sh = Math.floor(u * p.len); let t = 0; for (const k of p.ev) t += p.r[(k + sh) % p.len]; return a + t }, 0) / n - base
  const obs = stat(0)
  let extreme = 0
  for (let b = 0; b < SHIFTS; b++) if (Math.abs(stat(rand())) >= Math.abs(obs)) extreme++
  return { excess: pct(obs), p: Math.max(0.001, Number(((extreme + 1) / (SHIFTS + 1)).toFixed(3))) }
}

/** Where the closes fall: inside the bands, above or below. */
function coverage(list) {
  let n = 0, above = 0, below = 0
  for (const s of list) for (let i = s.from; i < s.close.length; i++) { n++; if (s.close[i] > s.bb.upper[i]) above++; else if (isLow(s, i)) below++ }
  return { inside: pct((n - above - below) / n, 1), above: pct(above / n, 1), below: pct(below / n, 1) }
}
/** The textbook bounce: does price close at the middle band within 10 or 20 sessions, and higher than at the signal? */
function bounce(list) {
  const out = {}
  for (const limit of [10, 20]) {
    let n = 0, touched = 0, higher = 0
    for (const s of list) for (let i = s.from; i + limit < s.close.length; i++) {
      if (!EVENTS.belowLower(s, i)) continue
      n++
      for (let k = i + 1; k <= i + limit; k++) if (s.close[k] >= s.bb.mid[k]) { touched++; if (s.close[k] > s.close[i]) higher++; break }
    }
    out[limit] = { n, reachedMiddle: pct(touched / n, 1), reachedMiddleHigher: pct(higher / n, 1) }
  }
  const dd = collect(list, MAIN, EVENTS.belowLower, (s, i, h) => Math.min(...s.close.slice(i, i + h + 1)) / s.close[i] - 1)
  return { ...out, furtherDrop20: { median: pct(quantile(dd, 0.5), 1), p10: pct(quantile(dd, 0.1), 1), worst: pct(Math.min(...dd), 1), none: pct(dd.filter((x) => x === 0).length / dd.length, 1) } }
}
/** How often the RSI already agrees when price closes under the lower band: is it an independent confirmation? */
function overlap(list) {
  let n = 0, rsi2 = 0, rsi14 = 0
  for (const s of list) for (let i = s.from; i < s.close.length; i++) if (EVENTS.belowLower(s, i)) { n++; if (s.rsi2[i] < 10) rsi2++; if (s.rsi[i] < 30) rsi14++ }
  return { n, rsi2Below10: pct(rsi2 / n, 1), rsi14Below30: pct(rsi14 / n, 1) }
}
/** After a squeeze: volatility, size of the move and what the first close outside the bands was worth. */
function squeezeStats(list) {
  const pick = (s, i) => s.squeeze[i], any = () => true, out = {}
  const prev = collect(list, MAIN, pick, (s, i, h) => vol(s, i - h, i)), next = collect(list, MAIN, pick, nextVol)
  out.n = next.length
  out.volBefore = pct(quantile(prev, 0.5), 1)
  out.volAfter = pct(quantile(next, 0.5), 1)
  out.volAnyDay = pct(quantile(collect(list, MAIN, any, nextVol), 0.5), 1)
  out.volRose = pct(next.filter((x, k) => x > prev[k]).length / next.length, 1)
  out.volTest = shiftTest(list, MAIN, pick, nextVol)
  for (const h of [MAIN, 60]) out[`absMove${h}`] = { signal: pct(quantile(collect(list, h, pick, absMove), 0.5)), base: pct(quantile(collect(list, h, any, absMove), 0.5)), ...shiftTest(list, h, pick, absMove) }
  // First close outside the bands in the 20 sessions after the squeeze.
  const brk = { up: [], down: [] }
  let none = 0, reversed = 0
  for (const s of list) for (let i = s.from; i + 2 * MAIN < s.close.length; i++) {
    if (!s.squeeze[i]) continue
    let k = i, side = 0
    for (; k <= i + MAIN && !side; k++) side = s.close[k] > s.bb.upper[k] ? 1 : isLow(s, k) ? -1 : 0
    if (!side) { none++; continue }
    k--
    brk[side > 0 ? 'up' : 'down'].push(fwd(s, k, MAIN))
    for (let m = k + 1; m <= k + MAIN; m++) if (side > 0 ? isLow(s, m) : s.close[m] > s.bb.upper[m]) { reversed++; break }
  }
  const total = brk.up.length + brk.down.length
  const side = (a) => ({ n: a.length, up: pct(up(a), 1), mean: pct(mean(a)), median: pct(quantile(a, 0.5)) })
  out.breakout = { none, up: side(brk.up), down: side(brk.down), oppositeBandWithin20: pct(reversed / total, 1) }
  return out
}

// ── Computation ───────────────────────────────────────────────────────────────
const all = (await loadSeries()).map(prepare)
const groups = {}
for (const g of ['us', 'industries', 'regions', 'fx', 'crypto']) {
  const list = all.filter((s) => s.group === g)
  const horizons = {}
  for (const h of HORIZONS) {
    horizons[h] = { base: summarise(list, h, () => true) }
    for (const [name, pick] of Object.entries(EVENTS)) horizons[h][name] = { ...summarise(list, h, pick), ...shiftTest(list, h, pick) }
  }
  const trend = {}
  for (const [k, cond] of [['aboveSma200', (s, i) => s.close[i] > s.ma[i]], ['belowSma200', (s, i) => s.close[i] <= s.ma[i]]]) {
    const pick = (s, i) => cond(s, i) && EVENTS.belowLower(s, i)
    trend[k] = { base: summarise(list, MAIN, cond), belowLower: { ...summarise(list, MAIN, pick), ...shiftTest(list, MAIN, pick) } }
  }
  const years = list.reduce((a, s) => a + (Date.parse(s.candles.at(-1).date) - Date.parse(s.candles[s.from].date)) / 31557600000, 0)
  groups[g] = {
    series: list.map((s) => ({ id: s.id, from: s.candles[s.from].date, to: s.candles.at(-1).date, sessions: s.close.length - s.from })),
    signalsPerYear: Number((horizons[MAIN].belowLower.n / years).toFixed(1)),
    coverage: coverage(list), horizons, trend, bounce: bounce(list), overlap: overlap(list), squeeze: squeezeStats(list),
  }
}
const us = all.filter((s) => s.group === 'us')
const eras = [['1927-1949', '1927', '1950'], ['1950-1979', '1950', '1980'], ['1980-1999', '1980', '2000'], ['2000-2026', '2000', '2027']].map(([label, a, b]) => {
  // Each era is cut out of the series, so signals, baseline and shift test stay inside it.
  const cut = us.map((s) => {
    const from = Math.max(s.from, s.candles.findIndex((c) => c.date >= a))
    let to = s.candles.findIndex((c) => c.date >= b); if (to < 0) to = s.candles.length
    return { ...s, from, close: s.close.slice(0, to) }
  })
  return { label, ...Object.fromEntries([5, MAIN].map((h) => [h, { base: summarise(cut, h, () => true), belowLower: { ...summarise(cut, h, EVENTS.belowLower), ...shiftTest(cut, h, EVENTS.belowLower) } }])) }
})
// 20-session distribution for the US market, used by the chart.
const EDGES = [-Infinity, -15, -10, -5, -2.5, 0, 2.5, 5, 10, 15, Infinity]
const hist = (pick) => { const r = collect(us, MAIN, pick).map((x) => 100 * x); return EDGES.slice(1).map((e, k) => Number((100 * r.filter((x) => x > EDGES[k] && x <= e).length / r.length).toFixed(1))) }
const histogram = { edges: EDGES.slice(1, -1), signal: hist(EVENTS.belowLower), base: hist(() => true) }

const result = { meta: { study: 'bollinger-bands', computedAt: '2026-12-25', dataThrough: END, period: BB, multiplier: K, squeezeLookback: LOOKBACK, rsiPeriod: PERIOD, sma: SMA, shifts: SHIFTS, sources: ['Kenneth R. French Data Library', 'European Central Bank', 'Binance'] }, groups, eras, histogram }

// ── Output ────────────────────────────────────────────────────────────────
const outDir = process.env.STUDY_OUT ?? '.'
for (const f of [OUT_JSON, OUT_CSV]) mkdirSync(join(outDir, f, '..'), { recursive: true })
writeFileSync(join(outDir, OUT_JSON), JSON.stringify(result, null, 2) + '\n')
const cols = ['n', 'up', 'mean', 'median', 'p10', 'p90', 'worst', 'excess', 'p']
const csv = ['# Trading Compendium - Bollinger Bands (20, 2) study. Aggregated statistics only; returns in %, no costs.', `# Sources: Kenneth R. French Data Library; ECB euro reference rates; Binance. Data through ${END}.`, `group,horizon_sessions,condition,${cols.join(',')}`]
for (const [g, d] of Object.entries(groups)) {
  for (const h of HORIZONS) for (const c of ['base', ...Object.keys(EVENTS)]) csv.push([g, h, c, ...cols.map((k) => d.horizons[h][c][k] ?? '')].join(','))
  for (const t of Object.keys(d.trend)) for (const c of ['base', 'belowLower']) csv.push([g, MAIN, `${t}:${c}`, ...cols.map((k) => d.trend[t][c][k] ?? '')].join(','))
}
for (const e of eras) for (const h of [5, MAIN]) for (const c of ['base', 'belowLower']) csv.push(['us', h, `${e.label}:${c}`, ...cols.map((k) => e[h][c][k] ?? '')].join(','))
csv.push('', '# Squeeze: annualised volatility over 20 sessions (median, %) and size of the move whatever its direction (median, %)', 'group,squeezes,vol_before,vol_after,vol_any_day,vol_rose_share,vol_p,abs_move_20,abs_move_20_any_day,abs_move_20_p,abs_move_60,abs_move_60_any_day,abs_move_60_p')
for (const [g, { squeeze: q }] of Object.entries(groups)) csv.push([g, q.n, q.volBefore, q.volAfter, q.volAnyDay, q.volRose, q.volTest.p, q.absMove20.signal, q.absMove20.base, q.absMove20.p, q.absMove60.signal, q.absMove60.base, q.absMove60.p].join(','))
csv.push('', '# Share of closes inside and outside the bands (%)', 'group,inside,above,below')
for (const [g, { coverage: c }] of Object.entries(groups)) csv.push([g, c.inside, c.above, c.below].join(','))
writeFileSync(join(outDir, OUT_CSV), csv.join('\n') + '\n')
console.log(csv.slice(2).join('\n'))
for (const [g, d] of Object.entries(groups)) console.log(g, d.signalsPerYear, JSON.stringify(d.overlap), JSON.stringify(d.bounce), JSON.stringify(d.squeeze.breakout))
console.log(JSON.stringify(histogram))
