# Strategy

## The problem
The score is the final BTC multiplied by one minus the worst drawdown of
the equity curve. That makes capital preservation worth as much as profit:
a strategy that ends at 1.03 BTC after dipping 3% scores about the same as
one that ends at 1.00 BTC with no dip at all, and every dip below the
starting 1 BTC counts against the score even if the account later recovers.
Trading also costs 0.3% per fill (0.6% round trip) and the smallest trade
is 20% of total holdings, so frequent trading is expensive and positions
are chunky. The house momentum baseline shows the failure mode: hundreds
of trades, 23% of the starting BTC paid in fees, a 21% drawdown.

## How the bot decides
The bot is a selective trend follower with strict drawdown control. For
each asset (ETH, SOL, RAY quoted in BTC) it tracks:
- a fast EMA (6 steps, 1.5 hours) and a slow EMA (48 steps, 12 hours) of
  closes;
- momentum over the last 12 steps (3 hours);
- volatility: the standard deviation of the last 32 log returns.

**Entry.** Buy 20% of total holdings in the single asset with the
strongest momentum, when all of these hold for it: the fast EMA is above
the slow EMA by at least 0.1%, the close is above the slow EMA, and
3-hour momentum exceeds both 0.3% and 1.2 × volatility × √12 (so the move
is large relative to recent noise, not just above the fee). At most one
position at a time: in testing, a second simultaneous position mostly
added correlated drawdown rather than diversification, because all three
assets tend to fall together against BTC. No entries in the first 24
steps (indicator warmup) or the last 4 steps (too little time to earn
back the round-trip fee), no entries while the portfolio is in drawdown
beyond the guard level or cooling down after a drawdown exit, no entries
while equity sits more than 0.6% below its peak (re-entries after losing
exits whipsaw more often than they recover), and no entries in
disorderly volatility (per-step volatility above 1.0%, or above 0.8% for
RAY, whose BTC-quoted moves are jumpier).

**Exit.** Sell the whole position when any of these triggers: a
volatility-scaled trailing stop (2% base, scaled by √(vol/0.4%) and
clamped to 0.8–8%, measured from the highest close since entry), the
fast EMA falls 0.2% below the slow EMA (trend break), a 2% hard stop
below the fill price, or the portfolio drawdown guard fires.

**Drawdown guard.** The bot replicates the house ledger accounting
exactly (BigInt pBTC: fills at the next candle's open, 0.3% fee,
positions marked at latest closes), so it knows its true equity and
drawdown from peak at every line. If drawdown reaches 1.0%, it closes
the position and stays out for 64 steps (16 hours). Because the score
multiplies final BTC by (1 − worst drawdown), cutting a losing streak
early protects the score more than hoping for a recovery.

**Insurance trade.** The rules require at least one filled trade. If
the bot reaches the last steps with none, it makes one 20% buy so the
entry stays prize-eligible.

## Why these choices
The scored window is future market data, so parameters were chosen for
robustness across many synthetic market paths rather than for the kit
practice window alone: block-bootstrap resamples of the practice window
(blocks of 16, 48, and 96 steps), a mirrored bear-market path,
volatility-scaled paths (×0.6, ×1.5, ×2.0), drift-shifted paths, jump
shocks, and trend-destroyed shuffled paths — about 200 scenarios, plus a
fresh-seed holdout set used only for final validation. Changes were
adopted only when they improved both the median and the lower quartile
of scores across scenarios. That process produced the one-position cap,
the strongest-momentum-only entry, the 1.0% drawdown guard, the 0.6%
entry drawdown gate, the volatility entry caps, and the 2% hard stop.
Rejected because they hurt the lower quartile or worst cases: larger
position sizes (25–30%), volatility-adaptive sizing, pyramiding,
pullback entries, time stops, per-asset re-entry cooldowns, profit-lock
trail tightening, and looser drawdown guards.

On the practice window this version scores about 0.991 (final BTC ≈
0.997, worst drawdown ≈ 0.6%, 4 trades, fees ≈ 0.24% of the starting
BTC), below the earlier two-position version's 1.016 on that one
trending window — the practice path rewarded re-entries that the
resampled paths punish. Across the scenario suite the median score
rises from about 0.965 to 0.986 and the worst decile from about 0.920
to 0.970, with the largest gains in chopped, shocked, and
high-volatility paths, which is the behavior the scoring formula
rewards when the future window is unknown.

The bot is deterministic (no randomness, no wall-clock use), reads one
JSON candle line and writes one JSON decision line in lockstep, answers
any line it cannot parse with a hold, and exits when stdin closes.
