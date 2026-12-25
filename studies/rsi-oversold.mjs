// Study: what happened after the daily RSI(14) fell below 30?
// https://tradingcompendium.com/en/technical-indicators/rsi
//
// Usage: node rsi-oversold.mjs              (downloads the data and computes)
//        node rsi-oversold.mjs --cache DIR  (keeps / reuses the downloads)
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
// Historical description, not trading advice. No costs are included.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'

const PERIOD = 14, HORIZONS = [5, 10, 20, 60], MAIN = 20, SMA = 200, SHIFTS = 5000
const END = '2026-10-30' // last day in the French library when the study was run
const FRENCH = 'https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/ftp'
const OUT_JSON = 'src/content/studies/rsi-oversold.json'
const OUT_CSV = 'public/data/studies/rsi-oversold.csv'

const cacheArg = process.argv.indexOf('--cache')
const CACHE = cacheArg > 0 ? process.argv[cacheArg + 1] : mkdtempSync(join(tmpdir(), 'rsi-'))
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

// ── Statistics ───────────────────────────────────────────────────────────
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length
const quantile = (a, q) => { const s = [...a].sort((x, y) => x - y), p = (s.length - 1) * q, i = Math.floor(p); return s[i] + (s[Math.min(i + 1, s.length - 1)] - s[i]) * (p - i) }
const up = (a) => a.filter((x) => x > 0).length / a.length
const pct = (x, d = 2) => Number((100 * x).toFixed(d))
let seed = 20261223
const rand = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }

const EVENTS = {
  below30: (r, i) => r[i - 1] >= 30 && r[i] < 30,
  backAbove30: (r, i) => r[i - 1] < 30 && r[i] >= 30,
  above70: (r, i) => r[i - 1] <= 70 && r[i] > 70,
}

function prepare(s) {
  const close = s.candles.map((c) => c.close), rsi = wilderRsi(close), ma = sma(close, SMA)
  // Everything starts where the 200-session average exists, so signals and
  // baseline come from exactly the same stretch of history.
  const from = SMA
  return { ...s, close, rsi, ma, from }
}
const fwd = (s, i, h) => s.close[i + h] / s.close[i] - 1

function summarise(list, h, pick) {
  const rows = []
  for (const s of list) for (let i = s.from; i + h < s.close.length; i++) if (pick(s, i)) rows.push(fwd(s, i, h))
  if (!rows.length) return null
  return { n: rows.length, up: pct(up(rows), 1), mean: pct(mean(rows)), median: pct(quantile(rows, 0.5)), p10: pct(quantile(rows, 0.1), 1), p90: pct(quantile(rows, 0.9), 1), worst: pct(quantile(rows, 0), 1) }
}

/**
 * Circular-shift test: all signals of a group are moved by the same random
 * number of sessions and the mean is recomputed. It keeps the clustering of the
 * signals in time and across series, which a t-test would ignore.
 */
function shiftTest(list, h, pick) {
  const prep = list.map((s) => {
    const len = s.close.length - h - s.from, r = new Float64Array(len), ev = []
    for (let k = 0; k < len; k++) { r[k] = fwd(s, s.from + k, h); if (pick(s, s.from + k)) ev.push(k) }
    return { len, r, ev }
  })
  const n = prep.reduce((a, p) => a + p.ev.length, 0)
  const base = prep.reduce((a, p) => a + p.ev.length * mean([...p.r]), 0) / n
  const stat = (u) => prep.reduce((a, p) => { const sh = Math.floor(u * p.len); let t = 0; for (const k of p.ev) t += p.r[(k + sh) % p.len]; return a + t }, 0) / n - base
  const obs = stat(0)
  let extreme = 0
  for (let b = 0; b < SHIFTS; b++) if (Math.abs(stat(rand())) >= Math.abs(obs)) extreme++
  return { excess: pct(obs), p: Number(((extreme + 1) / (SHIFTS + 1)).toFixed(3)) }
}

function afterSignal(list) {
  const under = [], dd = []
  for (const s of list) for (let i = s.from; i + MAIN < s.close.length; i++) {
    if (!EVENTS.below30(s.rsi, i)) continue
    let k = i; while (k < s.close.length && s.rsi[k] < 30) k++
    under.push(k - i)
    dd.push(Math.min(...s.close.slice(i, i + MAIN + 1)) / s.close[i] - 1)
  }
  return {
    sessionsBelow30: { median: quantile(under, 0.5), p90: Number(quantile(under, 0.9).toFixed(0)), max: Math.max(...under) },
    furtherDrop20: { median: pct(quantile(dd, 0.5), 1), p10: pct(quantile(dd, 0.1), 1), worst: pct(Math.min(...dd), 1), none: pct(dd.filter((x) => x === 0).length / dd.length, 1) },
  }
}

// ── Computation ───────────────────────────────────────────────────────────────
const all = (await loadSeries()).map(prepare)
const groups = {}
for (const g of ['us', 'industries', 'regions', 'fx', 'crypto']) {
  const list = all.filter((s) => s.group === g)
  const horizons = {}
  for (const h of HORIZONS) {
    horizons[h] = { base: summarise(list, h, () => true) }
    for (const [name, f] of Object.entries(EVENTS)) {
      const pick = (s, i) => f(s.rsi, i)
      horizons[h][name] = { ...summarise(list, h, pick), ...shiftTest(list, h, pick) }
    }
  }
  const trend = {}
  for (const [k, cond] of [['aboveSma200', (s, i) => s.close[i] > s.ma[i]], ['belowSma200', (s, i) => s.close[i] <= s.ma[i]]]) {
    const pick = (s, i) => cond(s, i) && EVENTS.below30(s.rsi, i)
    trend[k] = { base: summarise(list, MAIN, cond), below30: { ...summarise(list, MAIN, pick), ...shiftTest(list, MAIN, pick) } }
  }
  const years = list.reduce((a, s) => a + (Date.parse(s.candles.at(-1).date) - Date.parse(s.candles[s.from].date)) / 31557600000, 0)
  groups[g] = {
    series: list.map((s) => ({ id: s.id, from: s.candles[s.from].date, to: s.candles.at(-1).date, sessions: s.close.length - s.from })),
    signalsPerYear: Number((horizons[MAIN].below30.n / years).toFixed(1)),
    horizons, trend, ...afterSignal(list),
  }
}
const us = all.filter((s) => s.group === 'us')
const eras = [['1927-1949', '1927', '1950'], ['1950-1979', '1950', '1980'], ['1980-1999', '1980', '2000'], ['2000-2026', '2000', '2027']].map(([label, a, b]) => {
  // Each era is cut out of the series, so signals, baseline and shift test stay inside it.
  const cut = us.map((s) => {
    const from = Math.max(s.from, s.candles.findIndex((c) => c.date >= a))
    let to = s.candles.findIndex((c) => c.date >= b); if (to < 0) to = s.candles.length
    return { ...s, from, candles: s.candles.slice(0, to), close: s.close.slice(0, to), rsi: s.rsi.slice(0, to), ma: s.ma.slice(0, to) }
  })
  const pick = (s, i) => EVENTS.below30(s.rsi, i)
  return { label, ...Object.fromEntries([5, MAIN].map((h) => [h, { base: summarise(cut, h, () => true), below30: { ...summarise(cut, h, pick), ...shiftTest(cut, h, pick) } }])) }
})
// 20-session distribution for the US market, used by the chart.
const EDGES = [-Infinity, -15, -10, -5, -2.5, 0, 2.5, 5, 10, 15, Infinity]
const hist = (pick) => { const r = []; for (const s of us) for (let i = s.from; i + MAIN < s.close.length; i++) if (pick(s, i)) r.push(100 * fwd(s, i, MAIN)); return EDGES.slice(1).map((e, k) => Number((100 * r.filter((x) => x > EDGES[k] && x <= e).length / r.length).toFixed(1))) }
const histogram = { edges: EDGES.slice(1, -1), below30: hist((s, i) => EVENTS.below30(s.rsi, i)), base: hist(() => true) }

const result = { meta: { study: 'rsi-oversold', computedAt: '2026-12-23', dataThrough: END, period: PERIOD, sma: SMA, shifts: SHIFTS, sources: ['Kenneth R. French Data Library', 'European Central Bank', 'Binance'] }, groups, eras, histogram }

// ── Output ────────────────────────────────────────────────────────────────
const outDir = process.env.STUDY_OUT ?? '.'
for (const f of [OUT_JSON, OUT_CSV]) mkdirSync(join(outDir, f, '..'), { recursive: true })
writeFileSync(join(outDir, OUT_JSON), JSON.stringify(result, null, 2) + '\n')
const cols = ['n', 'up', 'mean', 'median', 'p10', 'p90', 'worst', 'excess', 'p']
const csv = ['# Trading Compendium - RSI(14) study. Aggregated statistics only; returns in %, no costs.', `# Sources: Kenneth R. French Data Library; ECB euro reference rates; Binance. Data through ${END}.`, `group,horizon_sessions,condition,${cols.join(',')}`]
for (const [g, d] of Object.entries(groups)) {
  for (const h of HORIZONS) for (const c of ['base', ...Object.keys(EVENTS)]) csv.push([g, h, c, ...cols.map((k) => d.horizons[h][c][k] ?? '')].join(','))
  for (const t of Object.keys(d.trend)) for (const c of ['base', 'below30']) csv.push([g, MAIN, `${t}:${c}`, ...cols.map((k) => d.trend[t][c][k] ?? '')].join(','))
}
for (const e of eras) for (const h of [5, MAIN]) for (const c of ['base', 'below30']) csv.push(['us', h, `${e.label}:${c}`, ...cols.map((k) => e[h][c][k] ?? '')].join(','))
writeFileSync(join(outDir, OUT_CSV), csv.join('\n') + '\n')
console.log(csv.slice(2).join('\n'))
for (const [g, d] of Object.entries(groups)) console.log(g, d.signalsPerYear, JSON.stringify(d.sessionsBelow30), JSON.stringify(d.furtherDrop20), d.series.map((s) => `${s.id} ${s.from}→${s.to} ${s.sessions}`).join('; '))
console.log(eras.map((e) => JSON.stringify(e)).join('\n')); console.log(JSON.stringify(histogram))
