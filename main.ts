// BTC Ledger bot: capital-preservation trend follower.
//
// The score is final BTC x (1 - worst drawdown), so this bot trades rarely
// and small. It holds at most one position, in the asset with the strongest
// momentum, and buys only when that asset's BTC-quoted price is in a
// confirmed multi-hour uptrend (fast EMA above slow EMA) with momentum over
// the last few hours well above the 0.3% fee, scaled by recent volatility.
// It exits on trend break, a volatility-scaled trailing stop, a hard stop,
// or when portfolio drawdown from its peak reaches the guard level (then it
// stays out for a cooldown). After any slip of more than 0.6% from the
// equity peak it stops opening new positions, and it skips entries in
// disorderly volatility (stricter for RAY). Position size is the 20%
// minimum chunk, and no new entries in the last steps. If it somehow
// reaches the end without a single filled trade (the rules require one),
// it makes one small insurance buy near the end.
//
// The bot replicates the house ledger accounting exactly (BigInt pBTC:
// fills at the next candle's open, 0.3% fee, equity marked at latest
// closes), so its equity and drawdown estimates match the grader's.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON candle line in, one JSON
// decision line out, in lockstep; read until stdin closes, then exit.

const STEP_MS = 900_000;
const TOTAL_STEPS = 288;
const START_PBTC = 1_000_000_000_000n;
const QTY_PER_UNIT = 1_000_000_000_000n;

// Strategy parameters, tuned on the kit practice window and checked for
// robustness on block-bootstrap resamples and a mirrored (bear) path.
const P = {
  emaF: 6, // fast EMA length, steps (15 min each)
  emaS: 48, // slow EMA length
  momLen: 12, // momentum lookback, steps
  momMin: 0.003, // minimum momentum to enter
  momVolK: 1.2, // momentum must also exceed k * vol * sqrt(momLen)
  entryBand: 0.001, // fast EMA must exceed slow EMA by this fraction
  exitBand: 0.002, // exit when fast EMA falls this fraction below slow EMA
  trail: 0.02, // trailing stop base fraction (scaled by volatility)
  trailVolExp: 0.5, // trail *= (vol / 0.004) ^ exp, clamped to [0.008, 0.08]
  stop: 0.02, // hard stop below entry fill price
  buyPct: 20, // percent of total holdings per buy
  maxPos: 1, // maximum simultaneous positions (one: correlated pairs deepen drawdowns)
  strongestOnly: true, // enter only the asset with the strongest momentum
  ddGuard: 0.010, // flatten and cool down at this portfolio drawdown
  entryDdMax: 0.006, // no new entries while drawdown from peak exceeds this
  volMaxAll: 0.010, // no entries in any asset above this per-step volatility
  rayVolMax: 0.008, // stricter volatility cap for RAY entries
  cooldown: 64, // steps to stay out after a drawdown exit
  warmup: 24, // no entries before this step
  noEntryTail: 4, // no new entries in the last this many steps
};

const HOLD = '{"action":"hold"}\n';
const value = (q: bigint, p: bigint): bigint => (q * p) / QTY_PER_UNIT;
const afterFee = (x: bigint): bigint => (x * 9970n) / 10000n;

interface AssetState {
  closes: number[]; // BTC price as float (pBTC / 1e12), signals only
  emaF: number;
  emaS: number;
  seen: boolean;
  qty: bigint; // exact position, 1e-12 units
  latest: bigint; // latest close, pBTC
  posPeak: number; // highest close since entry (float)
  posEntry: number; // fill price (float)
  inPos: boolean;
  pendSide: 'buy' | 'sell' | null;
  pendT: number;
  pendAmount: bigint; // buy: spend pBTC; sell: qty
}

const assets = new Map<string, AssetState>();
let btc = START_PBTC;
let peakEq = 1.0;
let haltedUntil = -1;
let tradesDone = 0;
let insuranceUsed = false;
let firstT: number | null = null;

function stateFor(a: string): AssetState {
  let s = assets.get(a);
  if (s === undefined) {
    s = {
      closes: [], emaF: 0, emaS: 0, seen: false, qty: 0n, latest: 0n,
      posPeak: 0, posEntry: 0, inPos: false, pendSide: null, pendT: 0, pendAmount: 0n,
    };
    assets.set(a, s);
  }
  return s;
}

function equityPbtc(): bigint {
  let e = btc;
  for (const s of assets.values()) {
    if (s.qty > 0n && s.latest > 0n) e += value(s.qty, s.latest);
  }
  return e;
}

/** Apply a pending order's fill at this candle's open (mirrors the house engine). */
function applyFill(s: AssetState, t: number, open: bigint): void {
  if (s.pendSide === null) return;
  const side = s.pendSide;
  const amount = s.pendAmount;
  const decidedT = s.pendT;
  s.pendSide = null;
  if (t !== decidedT + STEP_MS) return; // no candle at the next step: rejected
  if (side === 'buy') {
    const q = (afterFee(amount) * QTY_PER_UNIT) / open;
    if (q === 0n) return;
    btc -= amount;
    s.qty += q;
    s.inPos = true;
    s.posPeak = Number(open) / 1e12;
    s.posEntry = Number(open) / 1e12;
    tradesDone += 1;
  } else {
    btc += afterFee(value(amount, open));
    s.qty -= amount;
    if (s.qty <= 0n) {
      s.qty = 0n;
      s.inPos = false;
    }
    tradesDone += 1;
  }
}

function momentumOf(s: AssetState): number | null {
  const h = s.closes;
  if (h.length <= P.momLen) return null;
  return h[h.length - 1] / h[h.length - 1 - P.momLen] - 1;
}

function volatilityOf(s: AssetState): number {
  const h = s.closes;
  const from = Math.max(1, h.length - 32);
  const rets: number[] = [];
  for (let i = from; i < h.length; i++) rets.push(Math.log(h[i] / h[i - 1]));
  if (rets.length <= 4) return 0.004;
  const mu = rets.reduce((a, b) => a + b, 0) / rets.length;
  return Math.sqrt(rets.reduce((a, b) => a + (b - mu) * (b - mu), 0) / rets.length);
}

function decide(line: string): string {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' || !Number.isSafeInteger(t) ||
    typeof open !== 'string' || typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) || !/^[0-9]{1,20}$/.test(close)
  ) return HOLD;
  const tt = t as number;
  const o = BigInt(open);
  const cl = BigInt(close);
  if (o <= 0n || cl <= 0n) return HOLD;
  if (firstT === null) firstT = tt;
  const stepIdx = Math.round((tt - firstT) / STEP_MS);
  const stepsLeft = TOTAL_STEPS - 1 - stepIdx;

  const s = stateFor(asset);
  applyFill(s, tt, o);
  s.latest = cl;
  const cf = Number(cl) / 1e12;
  s.closes.push(cf);
  if (!s.seen) {
    s.emaF = cf; s.emaS = cf; s.seen = true;
  } else {
    s.emaF += (2 / (P.emaF + 1)) * (cf - s.emaF);
    s.emaS += (2 / (P.emaS + 1)) * (cf - s.emaS);
  }

  const eq = Number(equityPbtc()) / 1e12;
  if (eq > peakEq) peakEq = eq;
  const dd = peakEq > 0 ? 1 - eq / peakEq : 0;
  const vol = volatilityOf(s);
  let trail = P.trail * Math.pow(vol / 0.004, P.trailVolExp);
  trail = Math.min(Math.max(trail, 0.008), 0.08);

  if (s.inPos) {
    if (cf > s.posPeak) s.posPeak = cf;
    const trailHit = cf <= s.posPeak * (1 - trail);
    const trendOff = s.emaF < s.emaS * (1 - P.exitBand);
    const hardStop = cf <= s.posEntry * (1 - P.stop);
    const ddExit = dd >= P.ddGuard;
    if (trailHit || trendOff || hardStop || ddExit) {
      const e = equityPbtc();
      let q = ((e * 100n) / 100n * QTY_PER_UNIT) / cl;
      if (q > s.qty) q = s.qty;
      if (q > 0n) {
        s.pendSide = 'sell'; s.pendT = tt; s.pendAmount = q;
        if (ddExit) haltedUntil = stepIdx + P.cooldown;
        return '{"action":"sell","pct":100}\n';
      }
    }
    return HOLD;
  }

  // Entries.
  if (stepIdx < P.warmup) return HOLD;
  if (stepsLeft <= P.noEntryTail) {
    // Insurance: the rules require at least one filled trade.
    if (!insuranceUsed && tradesDone === 0 && stepsLeft >= 2 && stepIdx >= 200) {
      const e = equityPbtc();
      const spend = (e * 20n) / 100n;
      if (spend <= btc) {
        insuranceUsed = true;
        s.pendSide = 'buy'; s.pendT = tt; s.pendAmount = spend;
        return '{"action":"buy","pct":20}\n';
      }
    }
    return HOLD;
  }
  if (stepIdx <= haltedUntil || dd >= P.ddGuard) return HOLD;
  // Once equity has slipped more than entryDdMax from its peak, stop opening
  // new positions: re-entries after losing exits whipsaw more often than they
  // recover, and the score punishes the drawdown either way.
  if (dd > P.entryDdMax) return HOLD;
  // Skip entries in disorderly volatility; RAY gets a stricter cap.
  if (vol > P.volMaxAll) return HOLD;
  if (asset === 'RAY' && vol > P.rayVolMax) return HOLD;
  let npos = 0;
  for (const x of assets.values()) if (x.inPos) npos += 1;
  if (npos >= P.maxPos) return HOLD;
  const mom = momentumOf(s);
  if (mom === null) return HOLD;
  const need = Math.max(P.momMin, P.momVolK * vol * Math.sqrt(P.momLen));
  const trendOn = s.emaF > s.emaS * (1 + P.entryBand) && cf > s.emaS;
  if (!trendOn || mom <= need) return HOLD;
  if (P.strongestOnly) {
    let best: string | null = null;
    let bestMom = -Infinity;
    for (const [name, x] of assets) {
      const m = momentumOf(x);
      if (m !== null && m > bestMom) {
        bestMom = m;
        best = name;
      }
    }
    if (best !== null && best !== asset) return HOLD;
  }
  const e = equityPbtc();
  const spend = (e * BigInt(P.buyPct)) / 100n;
  let waiting = 0n;
  for (const x of assets.values()) if (x.pendSide === 'buy') waiting += x.pendAmount;
  if (spend > btc - waiting) return HOLD;
  s.pendSide = 'buy'; s.pendT = tt; s.pendAmount = spend;
  return `{"action":"buy","pct":${P.buyPct}}\n`;
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(decide(line))) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
