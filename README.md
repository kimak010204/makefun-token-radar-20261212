# makefun-token-radar-20261212

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/kimak010204/makefun-token-radar-20261212/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/kimak010204/makefun-token-radar-20261212/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar over the sealed DefiLlama snapshot: every protocol that records no token (all 40 watchlist protocols plus the early field below the $50M floor, 196 rows) ranked by an implied launch value — TVL × a category multiple calibrated from live peers' median market-cap/TVL (shrunk toward the global median) × a bounded seven-day growth factor × a longevity factor for years run without a token. Protocols whose token already trades sit in a separate calibration view, never in the ranking. Each row carries a concrete farm plan generated from its category, chains, TVL and age, with costs and durations; the dashboard is sortable and filterable with a detail view showing each protocol's valuation arithmetic.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=../input MAKEFUN_OUTPUT_DIR=out node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=t87hzjc5&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
