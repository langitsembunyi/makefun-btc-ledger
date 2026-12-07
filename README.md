# BTC Ledger bot

[![make.fun](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/langitsembunyi/makefun-btc-ledger/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/langitsembunyi/makefun-btc-ledger/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

An entry for the [make.fun BTC Ledger bounty](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4).

A capital-preservation trend-following bot for the make.fun bounty
"BTC Ledger: Trade 3 Assets, Keep the Most BTC". It trades ETH, SOL and
RAY against BTC on 15-minute candles, buying only confirmed multi-hour
uptrends with volatility-scaled momentum, exiting on trend breaks and
trailing stops, and flattening at a 1.5% portfolio drawdown. See
`STRATEGY.md` for how it decides.

`main.ts` (Node 22, no dependencies) speaks the agent-fun/btc-ledger/v1
line protocol: one JSON candle line in on stdin, one JSON decision line
out on stdout. MIT licensed.
