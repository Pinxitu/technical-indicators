// Study: does an ADX above 25 mean that the trend will go on?
// https://tradingcompendium.com/en/technical-indicators/adx-average-directional-index
//
// Usage: node adx-trend-strength.mjs              (downloads the data and computes)
//        node adx-trend-strength.mjs --cache DIR  (keeps / reuses the downloads)
// The first run takes about 20 minutes: the Taiwan Stock Exchange serves one
// month per request and the script waits between requests. Use --cache.
//
// Reproducible: definitions fixed beforehand, fixed random seed, no optimised
// parameters, no dependencies (Node >= 20).
//
// Data (downloaded from the source, never redistributed here):
//  - Taiwan Stock Exchange, TAIEX daily open/high/low/close since 1999 (Open
//    Government Data License, data.gov.tw dataset 11755).
//  - Binance, public daily klines API (open/high/low/close).
//  - Kenneth R. French Data Library: summary statistics, charts and figures are
//    allowed; redistributing the data is not. Only aggregated results are saved.
//  - European Central Bank, euro foreign exchange reference rates.
//
// Two versions of the indicator:
//  - Real ADX (14, Wilder): Taiwan, Bitcoin and Ether, which have highs and lows.
//  - Closing-price ADX: the French and ECB series only have one price a day, so
//    high = low = close. Its scale differs, so the levels 20, 25 and 40 are
//    replaced by the levels exceeded on the same share of days, measured on the
//    three series that have both versions (`calibration` in the JSON).
//
// Definitions (daily; the direction is the higher of +DI and -DI):
//  - cross25: ADX closes above 25, previous session not above it.
//  - peak40: first fall of the ADX after going above 40 (once per excursion).
//  - diCross: +DI and -DI swap places; High = ADX > 25, Low = ADX < 20.
//  - emaCross: the 20 and 50-session EMAs swap places; High = ADX > 25,
//    NotHigh = ADX <= 25.
//  - Returns are measured in the direction of the signal: a fall after a
//    bearish signal counts as a gain. The baseline is the same mix of bullish
//    and bearish positions opened on any day of the same series.
//  - Efficiency: net move over 20 sessions / sum of the daily moves (Kaufman).
//    1 = straight line, near 0 = back and forth.
//
// p values are rounded to three decimals, with 0.001 as the floor.
// Historical description, not trading advice. No costs are included.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'

const PERIOD = 14, HORIZONS = [5, 10, 20, 60], MAIN = 20, WARMUP = 200, SHIFTS = 5000
const END = '2026-10-30' // last day in the French library when the study was run
const FRENCH = 'https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/ftp'
const OUT_JSON = 'src/content/studies/adx-trend-strength.json'
const OUT_CSV = 'public/data/studies/adx-trend-strength.csv'

const cacheArg = process.argv.indexOf('--cache')
const CACHE = cacheArg > 0 ? process.argv[cacheArg + 1] : mkdtempSync(join(tmpdir(), 'adx-'))
mkdirSync(CACHE, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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
/** Taiwan's main index, one request per month since January 1999. */
async function taiex() {
  const file = join(CACHE, 'taiex.json')
  if (!existsSync(file)) {
    const all = []
    for (let y = 1999, m = 1; `${y}-${String(m).padStart(2, '0')}` <= END.slice(0, 7); m === 12 ? (y++, (m = 1)) : m++) {
      const url = `https://www.twse.com.tw/rwd/en/TAIEX/MI_5MINS_HIST?date=${y}${String(m).padStart(2, '0')}01&response=json`
      const j = await (await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' } })).json()
      if (j.stat !== 'OK') throw new Error(`TAIEX ${y}-${m}: ${j.stat}`)
      for (const d of j.data) all.push([d[0].replaceAll('/', '-'), ...d.slice(1).map((x) => Number(x.replaceAll(',', '')))])
      await sleep(3000)
    }
    writeFileSync(file, JSON.stringify(all))
  }
  return JSON.parse(readFileSync(file, 'utf8'))
}
async function binance(sym) {
  const file = join(CACHE, `${sym}-ohlc.json`)
  if (!existsSync(file)) {
    const all = []
    for (let from = 0; ; ) {
      const res = await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${sym}&interval=1d&limit=1000&startTime=${from}`)
      if (!res.ok) throw new Error(`${sym}: HTTP ${res.status}`)
      const k = await res.json()
      all.push(...k.map((r) => [new Date(r[0]).toISOString().slice(0, 10), ...r.slice(1, 5).map(Number)]))
      if (k.length < 1000) break
      from = k.at(-1)[0] + 1
    }
    writeFileSync(file, JSON.stringify(all))
  }
  return JSON.parse(readFileSync(file, 'utf8'))
}
async function loadSeries() {
  const out = []
  const add = (group, id, candles) => out.push({ group, id, ohlc: candles[0].high !== undefined, candles: candles.filter((c) => c.date <= END) })
  const ohlc = (rows) => rows.map(([date, , high, low, close]) => ({ date, high, low, close }))
  add('taiwan', 'taiex', ohlc(await taiex()))
  add('crypto', 'btcusdt', ohlc(await binance('BTCUSDT')))
  add('crypto', 'ethusdt', ohlc(await binance('ETHUSDT')))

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
  return out
}

// ── Indicators ───────────────────────────────────────────────────────────
/** Wilder's directional system: +DI, -DI and ADX. */
export function dmi(high, low, close, n = PERIOD) {
  const len = close.length, plus = new Array(len).fill(NaN), minus = [...plus], adx = [...plus]
  let tr = 0, pdm = 0, mdm = 0, sum = 0
  for (let i = 1; i < len; i++) {
    const up = high[i] - high[i - 1], dn = low[i - 1] - low[i]
    const p = up > dn && up > 0 ? up : 0, m = dn > up && dn > 0 ? dn : 0
    const t = Math.max(high[i], close[i - 1]) - Math.min(low[i], close[i - 1])
    if (i <= n) { tr += t; pdm += p; mdm += m } else { tr += t - tr / n; pdm += p - pdm / n; mdm += m - mdm / n }
    if (i < n) continue
    plus[i] = tr ? (100 * pdm) / tr : 0
    minus[i] = tr ? (100 * mdm) / tr : 0
    const dx = pdm + mdm ? (100 * Math.abs(pdm - mdm)) / (pdm + mdm) : 0
    if (i < 2 * n - 1) sum += dx
    else if (i === 2 * n - 1) adx[i] = (sum + dx) / n
    else adx[i] = (adx[i - 1] * (n - 1) + dx) / n
  }
  return { plus, minus, adx }
}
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
function ema(close, n) {
  const out = []
  close.forEach((c, i) => out.push(i ? out[i - 1] + (2 / (n + 1)) * (c - out[i - 1]) : c))
  return out
}

// ── Statistics ───────────────────────────────────────────────────────────
const mean = (a) => { let s = 0; for (const x of a) s += x; return s / a.length }
const quantile = (a, q) => { const s = Float64Array.from(a).sort(), p = (s.length - 1) * q, i = Math.floor(p); return s[i] + (s[Math.min(i + 1, s.length - 1)] - s[i]) * (p - i) }
const pct = (x, d = 2) => Number((100 * x).toFixed(d))
const round = (x, d) => Number(x.toFixed(d))
const share = (a, f) => pct(a.filter(f).length / a.length, 1)
let seed = 20261230
const rand = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }

function indicators(s, real) {
  const close = s.candles.map((c) => c.close)
  return dmi(real ? s.candles.map((c) => c.high) : close, real ? s.candles.map((c) => c.low) : close, close)
}
/** Closing-price levels exceeded on the same share of days as 20, 25 and 40 in the real ADX. */
function calibrate(list) {
  const real = [], flat = [], pairs = []
  for (const s of list) {
    const a = indicators(s, true), b = indicators(s, false)
    for (let i = WARMUP; i < s.candles.length; i++) { real.push(a.adx[i]); flat.push(b.adx[i]); pairs.push([a.adx[i], b.adx[i], a.plus[i] > a.minus[i], b.plus[i] > b.minus[i]]) }
  }
  const level = (x) => Math.round(quantile(flat, real.filter((v) => v <= x).length / real.length))
  const levels = { low: level(20), high: level(25), peak: level(40) }
  const ma = mean(real), mb = mean(flat)
  let ab = 0, aa = 0, bb = 0
  for (const [x, y] of pairs) { ab += (x - ma) * (y - mb); aa += (x - ma) ** 2; bb += (y - mb) ** 2 }
  return {
    days: real.length, levels, correlation: round(ab / Math.sqrt(aa * bb), 2),
    sameSide25: share(pairs, ([x, y]) => x > 25 === y > levels.high),
    sameDirection: share(pairs, ([, , x, y]) => x === y),
  }
}
function prepare(s, flatLevels) {
  const close = s.candles.map((c) => c.close), { plus, minus, adx } = indicators(s, s.ohlc)
  const lv = s.ohlc ? { low: 20, high: 25, peak: 40 } : flatLevels
  const path = [0]
  for (let i = 1; i < close.length; i++) path.push(path[i - 1] + Math.abs(close[i] - close[i - 1]))
  const peak = new Array(close.length).fill(false)
  for (let i = 1, done = true; i < close.length; i++) {
    if (!(adx[i - 1] > lv.peak) && adx[i] > lv.peak) done = false
    if (!done && adx[i] < adx[i - 1]) { peak[i] = true; done = true }
  }
  return { ...s, close, plus, minus, adx, lv, path, peak, rsi: wilderRsi(close), fast: ema(close, 20), slow: ema(close, 50), from: WARMUP }
}
const lead = (s, i) => (s.plus[i] > s.minus[i] ? 1 : -1)
const trendSide = (s, i) => (s.fast[i] > s.slow[i] ? 1 : -1)
const isHigh = (s, i) => s.adx[i] > s.lv.high
const isLow = (s, i) => s.adx[i] < s.lv.low
const swap = (f) => (s, i) => (f(s, i) !== f(s, i - 1) ? f(s, i) : 0)
const only = (f, cond) => (s, i) => (cond(s, i) ? f(s, i) : 0)
const diCross = swap(lead), emaCross = swap(trendSide)
// Every event returns the direction of the signal: 1, -1 or 0 (no signal).
const EVENTS = {
  cross25: (s, i) => (isHigh(s, i) && !isHigh(s, i - 1) ? lead(s, i) : 0),
  peak40: (s, i) => (s.peak[i] ? lead(s, i) : 0),
  diCross, diCrossHigh: only(diCross, isHigh), diCrossLow: only(diCross, isLow),
  emaCross, emaCrossHigh: only(emaCross, isHigh), emaCrossNotHigh: only(emaCross, (s, i) => !isHigh(s, i)),
}
const fwd = (s, i, h) => s.close[i + h] / s.close[i] - 1
const efficiency = (s, a, b) => { const p = s.path[b] - s.path[a]; return p ? Math.abs(s.close[b] - s.close[a]) / p : 0 }
const nextEff = (s, i, h) => efficiency(s, i, i + h)

/**
 * Circular-shift test: all signals of a group, with their directions, are moved
 * by the same random number of sessions and the mean is recomputed. It keeps
 * their clustering in time and across series, which a t-test would ignore.
 */
function test(list, h, event, val = fwd) {
  const prep = list.map((s) => {
    const len = s.close.length - h - s.from, r = new Float64Array(len), at = [], dir = []
    let pos = 0, neg = 0, tot = 0
    for (let k = 0; k < len; k++) {
      const v = val(s, s.from + k, h), d = event(s, s.from + k)
      r[k] = v; tot += v
      if (v > 0) pos++; else if (v < 0) neg++
      if (d) { at.push(k); dir.push(d) }
    }
    return { len, r, at, dir, pos: pos / len, neg: neg / len, avg: tot / len }
  })
  const obs = [], n = prep.reduce((a, p) => a + p.at.length, 0)
  if (!n) return null
  let baseUp = 0, base = 0, longs = 0
  for (const p of prep) p.at.forEach((k, j) => { const d = p.dir[j]; obs.push(d * p.r[k]); base += d * p.avg; baseUp += d > 0 ? p.pos : p.neg; if (d > 0) longs++ })
  base /= n
  const stat = (u) => { let t = 0; for (const p of prep) { const sh = Math.floor(u * p.len); for (let j = 0; j < p.at.length; j++) t += p.dir[j] * p.r[(p.at[j] + sh) % p.len] } return t / n - base }
  const excess = mean(obs) - base
  let extreme = 0
  for (let b = 0; b < SHIFTS; b++) if (Math.abs(stat(rand())) >= Math.abs(excess)) extreme++
  return {
    n, longs, hit: share(obs, (x) => x > 0), baseHit: pct(baseUp / n, 1), mean: pct(mean(obs)), baseMean: pct(base), median: pct(quantile(obs, 0.5)),
    p10: pct(quantile(obs, 0.1), 1), p90: pct(quantile(obs, 0.9), 1), excess: pct(excess), p: Math.max(0.001, round((extreme + 1) / (SHIFTS + 1), 3)),
  }
}
/** What the 20 sessions before and after looked like, by ADX zone. */
function zones(list) {
  const zone = { low: isLow, middle: (s, i) => !isLow(s, i) && !isHigh(s, i), high: isHigh, any: () => true }
  const out = {}
  for (const [name, cond] of Object.entries(zone)) {
    const before = [], after = [], follow = []
    let days = 0, all = 0
    for (const s of list) for (let i = s.from; i < s.close.length; i++) {
      all++
      if (!cond(s, i)) continue
      days++
      if (i + MAIN >= s.close.length) continue
      before.push(efficiency(s, i - MAIN, i)); after.push(nextEff(s, i, MAIN)); follow.push(lead(s, i) * fwd(s, i, MAIN))
    }
    out[name] = { days: pct(days / all, 1), before: round(mean(before), 3), after: round(mean(after), 3), followHit: share(follow, (x) => x > 0), followMean: pct(mean(follow)) }
    if (name !== 'any') {
      out[name].afterP = test(list, MAIN, (s, i) => (cond(s, i) ? 1 : 0), nextEff).p
      const f = test(list, MAIN, (s, i) => (cond(s, i) ? lead(s, i) : 0))
      Object.assign(out[name], { followBaseHit: f.baseHit, followBaseMean: f.baseMean, followP: f.p })
    }
  }
  return out
}
/** Share of crossovers undone by the opposite crossover within `limit` sessions. */
function whipsaws(list, event, cross, limit) {
  let n = 0, undone = 0
  for (const s of list) for (let i = s.from; i + limit < s.close.length; i++) {
    if (!event(s, i)) continue
    n++
    for (let k = i + 1; k <= i + limit; k++) if (cross(s, k)) { undone++; break }
  }
  return { n, undone: pct(undone / n, 1) }
}
const rsi30 = (s, i) => s.rsi[i] < 30 && !(s.rsi[i - 1] < 30)

// ── Computation ───────────────────────────────────────────────────────────────
const raw = await loadSeries()
const calibration = calibrate(raw.filter((s) => s.ohlc))
const all = raw.map((s) => prepare(s, calibration.levels))
const groups = {}
for (const g of ['taiwan', 'crypto', 'us', 'industries', 'regions', 'fx']) {
  const list = all.filter((s) => s.group === g)
  const horizons = Object.fromEntries(HORIZONS.map((h) => [h, Object.fromEntries(Object.entries(EVENTS).map(([k, e]) => [k, test(list, h, e)]))]))
  const adx = list.flatMap((s) => s.adx.slice(s.from))
  const years = list.reduce((a, s) => a + (Date.parse(s.candles.at(-1).date) - Date.parse(s.candles[s.from].date)) / 31557600000, 0)
  groups[g] = {
    adx: list[0].ohlc ? 'real' : 'closing prices',
    series: list.map((s) => ({ id: s.id, from: s.candles[s.from].date, to: s.candles.at(-1).date, sessions: s.close.length - s.from })),
    signalsPerYear: round(horizons[MAIN].cross25.n / years, 1),
    level: { median: round(quantile(adx, 0.5), 1), p90: round(quantile(adx, 0.9), 1), above50: share(adx, (x) => x > 50), above60: share(adx, (x) => x > 60), above75: share(adx, (x) => x > 75), max: round(quantile(adx, 1), 1) },
    zones: zones(list), horizons,
    // Does the trend get straighter or more broken after each event?
    efficiency: Object.fromEntries(['cross25', 'peak40'].map((k) => { const t = test(list, MAIN, (s, i) => Math.abs(EVENTS[k](s, i)), nextEff); return [k, { n: t.n, after: round(t.mean / 100, 3), any: round(t.baseMean / 100, 3), p: t.p }] })),
    split: Object.fromEntries([['bullish', 1], ['bearish', -1]].map(([k, d]) => [k, test(list, MAIN, (s, i) => (EVENTS.cross25(s, i) === d ? d : 0))])),
    rsiBelow30: Object.fromEntries([['all', () => true], ['adxLow', isLow], ['adxHigh', isHigh]].map(([k, c]) => [k, test(list, MAIN, (s, i) => (rsi30(s, i) && c(s, i) ? 1 : 0))])),
    whipsaws: {
      diWithin10: { all: whipsaws(list, diCross, diCross, 10), high: whipsaws(list, EVENTS.diCrossHigh, diCross, 10), low: whipsaws(list, EVENTS.diCrossLow, diCross, 10) },
      emaWithin20: { all: whipsaws(list, emaCross, emaCross, 20), high: whipsaws(list, EVENTS.emaCrossHigh, emaCross, 20), notHigh: whipsaws(list, EVENTS.emaCrossNotHigh, emaCross, 20) },
    },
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
  return { label, cross25: test(cut, MAIN, EVENTS.cross25) }
})
// 20-session distribution for the US market, used by the chart: after the
// signal, and the same mix of bullish and bearish positions on any day.
const EDGES = [-Infinity, -15, -10, -5, -2.5, 0, 2.5, 5, 10, 15, Infinity]
const signal = [], anyDay = []
for (const s of us) for (let i = s.from; i + MAIN < s.close.length; i++) { const d = EVENTS.cross25(s, i), r = 100 * fwd(s, i, MAIN); anyDay.push(r); if (d) signal.push(d * r) }
const longShare = groups.us.horizons[MAIN].cross25.longs / groups.us.horizons[MAIN].cross25.n
const bins = (r, sign = 1) => EDGES.slice(1).map((e, k) => r.filter((x) => sign * x > EDGES[k] && sign * x <= e).length / r.length)
const long = bins(anyDay), short = bins(anyDay, -1)
const histogram = { edges: EDGES.slice(1, -1), signal: bins(signal).map((x) => pct(x, 1)), base: long.map((x, k) => pct(longShare * x + (1 - longShare) * short[k], 1)) }

const result = { meta: { study: 'adx-trend-strength', computedAt: '2026-12-30', dataThrough: END, period: PERIOD, warmup: WARMUP, shifts: SHIFTS, sources: ['Taiwan Stock Exchange', 'Binance', 'Kenneth R. French Data Library', 'European Central Bank'] }, calibration, groups, eras, histogram }

// ── Output ────────────────────────────────────────────────────────────────
const outDir = process.env.STUDY_OUT ?? '.'
for (const f of [OUT_JSON, OUT_CSV]) mkdirSync(join(outDir, f, '..'), { recursive: true })
writeFileSync(join(outDir, OUT_JSON), JSON.stringify(result, null, 2) + '\n')
const cols = ['n', 'longs', 'hit', 'baseHit', 'mean', 'baseMean', 'median', 'p10', 'p90', 'excess', 'p']
const line = (t) => cols.map((k) => t?.[k] ?? '').join(',')
const csv = [
  '# Trading Compendium - ADX(14) study. Aggregated statistics only; returns in %, in the direction of the signal, no costs.',
  `# Sources: Taiwan Stock Exchange (TAIEX); Binance; Kenneth R. French Data Library; ECB euro reference rates. Data through ${END}.`,
  `# taiwan and crypto: real ADX. Other groups: closing-price ADX, with levels ${calibration.levels.low}/${calibration.levels.high}/${calibration.levels.peak} instead of 20/25/40.`,
  `group,horizon_sessions,signal,${cols.join(',')}`,
]
for (const [g, d] of Object.entries(groups)) {
  for (const h of HORIZONS) for (const k of Object.keys(EVENTS)) csv.push(`${g},${h},${k},${line(d.horizons[h][k])}`)
  for (const k of Object.keys(d.split)) csv.push(`${g},${MAIN},cross25:${k},${line(d.split[k])}`)
  for (const k of Object.keys(d.rsiBelow30)) csv.push(`${g},${MAIN},rsiBelow30:${k},${line(d.rsiBelow30[k])}`)
}
for (const e of eras) csv.push(`us,${MAIN},cross25:${e.label},${line(e.cross25)}`)
csv.push('', '# ADX zones: share of days, efficiency of the 20 sessions before and after (1 = straight line), and result of following the higher DI line', 'group,zone,days_share,efficiency_before,efficiency_after,efficiency_after_p,follow_hit,follow_base_hit,follow_mean,follow_base_mean,follow_p')
for (const [g, d] of Object.entries(groups)) for (const [z, x] of Object.entries(d.zones)) csv.push([g, z, x.days, x.before, x.after, x.afterP ?? '', x.followHit, x.followBaseHit ?? '', x.followMean, x.followBaseMean ?? '', x.followP ?? ''].join(','))
csv.push('', '# Crossovers undone by the opposite one (DI lines within 10 sessions, 20/50 EMAs within 20)', 'group,crossover,adx,crossovers,undone_share')
for (const [g, d] of Object.entries(groups)) for (const [w, x] of Object.entries(d.whipsaws)) for (const [k, v] of Object.entries(x)) csv.push([g, w, k, v.n, v.undone].join(','))
writeFileSync(join(outDir, OUT_CSV), csv.join('\n') + '\n')
console.log(csv.join('\n'))
console.log(JSON.stringify(calibration), JSON.stringify(histogram))
for (const [g, d] of Object.entries(groups)) console.log(g, d.signalsPerYear, JSON.stringify(d.level), JSON.stringify(d.efficiency))
