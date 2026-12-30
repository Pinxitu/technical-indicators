# Studies

What happened after a textbook signal, measured on public daily data and compared with **any ordinary
day** of the same series. The rules are fixed before looking at the results, nothing is optimised, and
whatever comes out is published, including when it contradicts the textbook.

| Study | Script | Results | Write-up |
|---|---|---|---|
| Daily RSI(14) crossing below 30 | [`rsi-oversold.mjs`](./rsi-oversold.mjs) | [CSV](./rsi-oversold.csv) | [RSI](https://tradingcompendium.com/en/technical-indicators/rsi#rsi-below-30) |
| Daily ADX(14) crossing above 25, peaks above 40 and +DI/−DI crossovers | [`adx-trend-strength.mjs`](./adx-trend-strength.mjs) | [CSV](./adx-trend-strength.csv) | [ADX](https://tradingcompendium.com/en/technical-indicators/adx-average-directional-index#adx-above-25) |
| Daily close outside the Bollinger Bands (20, 2), and squeezes | [`bollinger-bands.mjs`](./bollinger-bands.mjs) | [CSV](./bollinger-bands.csv) | [Bollinger Bands](https://tradingcompendium.com/en/technical-indicators/bollinger-bands#closes-below-the-lower-band) |

## In short

US stock market, 1927-2026, 20 sessions after the signal:

| Signal | Cases | Up after signal | Up, any day | p |
|---|---|---|---|---|
| RSI(14) crosses below 30 | 320 | 58.4% | 62.9% | 0.183 |
| First close below the lower Bollinger Band | 697 | 60.0% | 62.9% | 0.26 |

- Neither signal was followed by a quick rebound. Five sessions later the market was up 45.9% and 50.9% of the time, against 58.5% on any day.
- After 194 Bollinger squeezes (BandWidth at a six-month low), volatility rose from 9.0% to 10.4% a year (medians) but stayed below its usual 10.9%, and the 20-session move was 2.60%, against 2.86% on any day.
- Between 87% and 89% of daily closes fall inside the 20, 2 bands, not 95%.

- An ADX above 25 described the past, not the future. On Taiwan's TAIEX, the 20 sessions before it were straighter than usual (efficiency 0.34, any day 0.26); the 20 after it were not (0.23).
- Taking +DI/−DI crossovers only with the ADX above 25 gave worse results than with the ADX below 20 in all six groups of markets. The first cross above 25 did better: on the TAIEX the trend was ahead 20 sessions later in 61.6% of 112 cases, against 51.1% for the same positions on any day (p = 0.016), but not in currencies.

The CSV files also cover 12 US industries, Europe, Japan and Asia-Pacific, six currency pairs, Bitcoin
and Ether, four horizons and four periods.

## Run them

Node 20 or later, no dependencies. The scripts download the data and run in about a minute on an ordinary computer. The first run of the ADX study takes some 20 minutes more, because the Taiwan Stock Exchange serves one month per request; use `--cache`.

```bash
STUDY_OUT=out node studies/bollinger-bands.mjs
STUDY_OUT=out node studies/rsi-oversold.mjs --cache /tmp/study-data   # keeps the downloads
```

Results are written to `out/`. The seed and the last day are fixed, so the figures only change if a source
revises its history.

## Method

- **Baseline:** every session of the same series over the same years.
- **p:** circular-shift test. All the signals are moved together to 5,000 random positions in time, which
  keeps their clustering; p is the share that strays from the average at least as far as the real ones.
- **ADX:** the real indicator needs highs and lows, available for the TAIEX, Bitcoin and Ether. The other series only have closes, so they use a closing-price ADX with equivalent levels (see the header of the script).
- **Limits:** daily data only, no spreads, commissions or taxes. There are dozens of comparisons, so a p
  around 0.03 can easily be luck.

## Data

- [Kenneth R. French Data Library](https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/data_library.html)
  (© Eugene F. Fama and Kenneth R. French). Only aggregated statistics are stored here; the series are
  downloaded from the source and must not be redistributed.
- [ECB euro foreign exchange reference rates](https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html).
- Binance public daily klines.
- [Taiwan Stock Exchange](https://data.gov.tw/dataset/11755), TAIEX daily open, high, low and close (Open Government Data License).

The aggregated results may be reused under CC BY 4.0 with a link to the write-up. Found a mistake? Open an
issue. This describes the past; it is not trading advice.
