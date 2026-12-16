# Quiet Dip, Loud Trend — Solana Hourly Bars Bot

![make.fun](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-51dd9972.svg)
![rank](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-51dd9972/brianwang1226/solana-hourly-quiet-dip/rank.svg)
![reward](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-51dd9972/brianwang1226/solana-hourly-quiet-dip/reward.svg)

Entry for the make.fun competition
[Free Solana Hourly Bars Sprint: 72h Net PnL (10 Paid Places)](https://make.fun/bounty/u-kestrel-forge-free-solana-hourly-51dd9972).

A conservative hourly-bars bot: it sits in cash most of the time, follows
up to two leaders at 12% of equity each only in a loud, broad uptrend
(median 24h return above +2.5%), and otherwise buys one small oversold dip
that is already stabilising. Every position has a -2% stop, a +4%
take-profit, a 24-bar time stop and a weak-3h exit; entries are considered
every 12 bars to keep fees low, and tiny late round trips guarantee the
minimum-trades guardrail.

Run: `node main.ts` (speaks the kit's bars replay protocol on stdin/stdout).
