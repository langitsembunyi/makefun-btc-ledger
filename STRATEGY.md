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

**Entry.** Buy 20% of total holdings when all of these hold: the fast EMA
is above the slow EMA by at least 0.1%, the close is above the slow EMA,
and 3-hour momentum exceeds both 0.3% and 1.2 × volatility × √12 (so the
move is large relative to recent noise, not just above the fee). At most
two positions at once, no entries in the first 24 steps (indicator
warmup) or the last 4 steps (too little time to earn back the round-trip
fee), and no entries while the portfolio is in drawdown beyond the guard
level or cooling down after a drawdown exit.

**Exit.** Sell the whole position when any of these triggers: a
volatility-scaled trailing stop (2% base, scaled by √(vol/0.4%) and
clamped to 0.8–8%, measured from the highest close since entry), the fast
EMA falls 0.2% below the slow EMA (trend break), a 3% hard stop below the
fill price, or the portfolio drawdown guard fires.

**Drawdown guard.** The bot replicates the house ledger accounting exactly
(BigInt pBTC: fills at the next candle's open, 0.3% fee, positions marked
at latest closes), so it knows its true equity and drawdown from peak at
every line. If drawdown reaches 1.5%, it closes the position and stays
out for 64 steps (16 hours). Because the score multiplies final BTC by
(1 − worst drawdown), cutting a losing streak early protects the score
more than hoping for a recovery.

**Insurance trade.** The rules require at least one filled trade. If the
bot reaches the last steps with none, it makes one 20% buy so the entry
stays prize-eligible.

## Why these choices

Parameters were chosen on the kit practice window (1–4 Dec) and then
checked for robustness on block-bootstrap resamples of that window and on
a mirrored (bear-market) version of the path, to avoid fitting one
particular 3-day rally. On the practice window the bot scores about
1.016 (final BTC ≈ 1.028, worst drawdown ≈ 1.2%, 14 trades, fees ≈ 1% of
the starting BTC), versus 0.621 for the house momentum baseline. On
resampled paths it keeps drawdowns near 1–2% and loses only a few percent
in the worst cases, which is the behavior the scoring formula rewards.
Ideas that were tested and rejected because they hurt robustness:
pyramiding into winners, pullback entries, and time stops.

The bot is deterministic (no randomness, no wall-clock use), reads one
JSON candle line and writes one JSON decision line in lockstep, answers
any line it cannot parse with a hold, and exits when stdin closes.
