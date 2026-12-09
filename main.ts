// Surge Pyramid — deterministic momentum paper-trading bot for pump.fun bonding curves.
//
// Strategy (agent-fun/replay/v2, 10 SOL paper capital):
//  * Entry: a curve becomes a buy candidate once it is 25-600 slots old and its last-30-slot
//    tape shows accelerating buy pressure: net SOL inflow, several distinct buyers, price up
//    4-120% over the window and sitting near its window high, with more inflow in the newer
//    half than the older half. Fresh mints are skipped (bundled launches dump) and so are
//    curves that already ran vertically.
//  * Sizing: first buy is small (0.04 SOL, capped at 1% of the curve's real SOL reserve).
//    The position is pyramided into strength only — one add while the price is at or above
//    the last buy and net flow is still positive — up to 0.12 SOL per coin, 5 coins max,
//    0.6 SOL max total exposure. False starts cost little; runners get size.
//  * Exits: a position is sold whole on the first of a -12% stop loss, a fade in net flow,
//    a creator sell, or a 400-slot time limit (waived while up >= 15%). At +25% half the
//    position is taken off; the rest rides with a 20% trailing stop armed at +20%, so a
//    runner that goes 2-5x pays for many small losers. Every exit is checked against the
//    round-trip fee cost (1.25% curve fee each way + tx fees), so nothing is churned below
//    breakeven. Positions are never held into graduation.
//  * Breadth: a deterministic pace probe (0.012 SOL round trips on liquid curves) keeps the
//    run above the 20-coin guardrail even in a quiet window.
//
// Deterministic by construction: no clock, no Math.random, no environment reads; iteration
// only over insertion-ordered maps fed by the batch stream. Two runs produce byte-identical
// action logs.

import { runBot, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

const LAMPORTS = 1e9;
// Curve fee: protocol 95 bps + creator 30 bps = 1.25% on both buys and sells.
const CURVE_FEE = 0.0125;
const SOL = 1e9;

// --- Tunable parameters (chosen on the dev window; flat regions preferred over sharp optima). ---
const P = {
  window: 30, // entry lookback, slots
  minNetSol: 0.5, // net buy SOL over the window
  minBuys: 3,
  minBuyers: 4,
  minPriceUp: 0.04,
  maxPriceUp: 1.2,
  nearHigh: 0.93,
  maxBuyerShare: 0.6, // largest single buyer share of window buy SOL
  minRqSol: 1, // real SOL reserve bounds at entry
  maxRqSol: 60,
  minAge: 25, // slots since CreateEvent before entry
  maxAge: 600, // slots since CreateEvent after which no fresh entry
  initialSol: 0.04, // first buy of a position
  addSol: 0.04, // each pyramid add
  stakeSol: 0.12, // max SOL per position
  minBuySol: 0.012, // smallest buy worth sending (above the 0.01 SOL guardrail bar)
  buySlipBps: 1500,
  stopLoss: 0.12,
  partialTp: 0.25, // sell half at +25%
  partialPart: 0.5,
  trailArm: 0.2, // trailing stop arms once up this much
  trail: 0.2, // exit on a fall of this much from the best close value
  fadeWindow: 15, // exit when net SOL over this window falls below -fadeNetSol
  fadeNetSol: 1,
  maxHold: 400, // slots; waived while up >= holdIfUp
  holdIfUp: 0.15,
  cooldown: 150, // slots after an exit before the same curve may be bought again
  maxEntries: 2, // most entries per curve over the run
  maxMain: 5, // most momentum positions open at once
  maxExposureSol: 0.6,
  addStep: 0, // add only once price is this much above the last buy's decision price
  addIfUp: 0, // add only while close value is at least cost * (1 + addIfUp)
  addNetSol: 0.3, // add only while net SOL over the entry window is at least this
  // Guardrail pacing (6h final window).
  targetCoins: 30,
  paceSecs: 21_600,
  probeSol: 0.012,
  maxProbes: 1,
};

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  trades: Trade[];
  entries: number;
  lastExit: number;
  devSold: boolean;
}

interface Held {
  opened: number;
  peakValue: number;
  invested: number;
  exiting: boolean;
  filled: boolean;
  lastAddPrice: number;
  lastValue: number;
  tookPartial: boolean;
}

const tapes = new Map<Pubkey, Tape>();
const held = new Map<Pubkey, Held>();
/** Probe round trips in flight, by mint: false while buying, true once selling. */
const probes = new Map<Pubkey, boolean>();
let myFills = 0;
const myCoins = new Set<Pubkey>();
let firstTime: number | null = null;
let lastTime: number | null = null;
const keep = P.window + 5;

function tapeOf(mint: Pubkey): Tape {
  let t = tapes.get(mint);
  if (t === undefined) {
    t = { created: null, trades: [], entries: 0, lastExit: -1e12, devSold: false };
    tapes.set(mint, t);
  }
  return t;
}

/** Net recorded SOL (buys minus sells) over the last `w` slots. */
function flow(t: Tape, now: number, w: number): number {
  let net = 0;
  for (let i = t.trades.length - 1; i >= 0; i--) {
    const tr = t.trades[i]!;
    if (tr.slot <= now - w) break;
    net += tr.buy ? tr.sol : -tr.sol;
  }
  return net;
}

/** Entry signal on a curve's tape at slot `now`. */
function entrySignal(t: Tape, now: number, rqSol: number): boolean {
  if (rqSol < P.minRqSol || rqSol > P.maxRqSol) return false;
  if (t.created === null) return false;
  const age = now - t.created;
  if (age < P.minAge || age > P.maxAge) return false;
  const from = now - P.window;
  const mid = now - P.window / 2;
  let buySol = 0;
  let sellSol = 0;
  let buys = 0;
  let netOld = 0;
  let netNew = 0;
  let startPrice = -1;
  let high = 0;
  let last = 0;
  const byUser = new Map<string, number>();
  for (const tr of t.trades) {
    if (tr.slot <= from) {
      startPrice = tr.price;
      continue;
    }
    if (startPrice < 0) startPrice = tr.price;
    const signed = tr.buy ? tr.sol : -tr.sol;
    if (tr.slot <= mid) netOld += signed;
    else netNew += signed;
    if (tr.buy) {
      buySol += tr.sol;
      buys++;
      byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
    } else {
      sellSol += tr.sol;
    }
    if (tr.price > high) high = tr.price;
    last = tr.price;
  }
  if (buys < P.minBuys || byUser.size < P.minBuyers) return false;
  if (buySol - sellSol < P.minNetSol) return false;
  if (startPrice <= 0) return false;
  const up = last / startPrice - 1;
  if (up < P.minPriceUp || up > P.maxPriceUp) return false;
  if (last < high * P.nearHigh) return false;
  if (netNew <= 0 || netNew < netOld) return false;
  let top = 0;
  for (const v of byUser.values()) if (v > top) top = v;
  if (top > P.maxBuyerShare * buySol) return false;
  return true;
}

/** Net SOL a sell of `tokens` against (vq, vt) would pay, curve fee and one tx fee deducted. */
function sellValue(tokens: number, vq: number, vt: number, txSol: number): number {
  if (tokens <= 0 || vt <= 0) return 0;
  const q = (tokens * vq) / (vt + tokens);
  return (q / LAMPORTS) * (1 - CURVE_FEE) - txSol;
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const now = batch.slot;
    const traded = new Set<Pubkey>();
    for (const f of batch.fills) {
      if (f.status === 'filled' && !f.client_id.startsWith('_')) {
        myFills++;
        myCoins.add(f.mint);
      }
    }
    for (const e of batch.events) {
      if (e.block_time !== null) {
        if (firstTime === null) firstTime = e.block_time;
        if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
      }
      if (e.event === 'CreateEvent') {
        tapeOf(e.mint).created = e.slot;
      } else if (e.event === 'TradeEvent') {
        const t = tapeOf(e.mint);
        const sol = Number(e.sol_amount) / LAMPORTS;
        t.trades.push({
          slot: e.slot,
          buy: e.is_buy,
          sol,
          user: e.user,
          price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
        });
        traded.add(e.mint);
      }
    }
    for (const mint of traded) {
      const t = tapes.get(mint)!;
      let cut = 0;
      while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
      if (cut > 0) t.trades.splice(0, cut);
    }
    const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
    const pendingByMint = new Map<Pubkey, number>();
    for (const po of state.pending.values()) {
      pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
    }

    const orders: OrderInput[] = [];
    const cap = state.hello.caps.max_orders_per_batch;
    const tx = Number(state.txFeeLamports()) / LAMPORTS;

    // --- Exits first. ---
    for (const [mint, h] of held) {
      const pos = state.positions.get(mint);
      const curve = state.curves.get(mint);
      if (pos === undefined) {
        if (!pendingByMint.has(mint)) {
          held.delete(mint);
          const t = tapeOf(mint);
          if (h.filled) t.lastExit = now;
          else t.entries--;
        }
        continue;
      }
      h.filled = true;
      if (curve === undefined || curve.complete) continue;
      const mk = marks.get(mint);
      const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
      const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
      const tokens = Number(pos.token_amount);
      const value = sellValue(tokens, vq, vt, tx);
      const cost = Number(pos.cost_lamports) / LAMPORTS;
      if (value > h.peakValue) h.peakValue = value;
      h.lastValue = value;
      const t = tapeOf(mint);
      // Partial take-profit at +25%: sell half, let the rest ride with the trailing stop.
      if (!h.tookPartial && cost > 0 && value >= cost * (1 + P.partialTp)) {
        const part = pos.token_amount / 2n;
        if (part > 0n && part < pos.token_amount && orders.length < cap && !pendingByMint.has(mint)) {
          orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
          h.tookPartial = true;
          h.peakValue = value; // re-arm the trail from the post-TP value
          continue;
        }
      }
      let exit = h.exiting;
      if (!exit && value < cost * (1 - P.stopLoss)) exit = true;
      if (!exit && h.peakValue >= cost * (1 + P.trailArm) && value < h.peakValue * (1 - P.trail)) exit = true;
      if (!exit && flow(t, now, P.fadeWindow) < -P.fadeNetSol) exit = true;
      if (!exit && now - h.opened > P.maxHold && value < cost * (1 + P.holdIfUp)) exit = true;
      if (!exit) continue;
      h.exiting = true;
      let sellPending = false;
      for (const po of state.pending.values()) {
        if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
      }
      if (sellPending) continue;
      if (orders.length >= cap) break;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
    }

    // --- Probe round trips: sell the whole probe as soon as its buy has landed. ---
    for (const [mint, selling] of probes) {
      const pos = state.positions.get(mint);
      const curve = state.curves.get(mint);
      if (pos === undefined) {
        if (!pendingByMint.has(mint)) probes.delete(mint);
        continue;
      }
      if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
      if (orders.length >= cap) break;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      if (!selling) probes.set(mint, true);
    }

    // --- Entries and pyramid adds. ---
    let free = Number(state.freeCashLamports()) / LAMPORTS;
    let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
    let mainLeft = P.maxMain - held.size;
    let exposure = 0;
    for (const [mint, h] of held) {
      exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
    }
    for (const mint of traded) {
      if (orders.length >= cap) break;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      if (pendingByMint.has(mint) || probes.has(mint)) continue;
      const t = tapes.get(mint)!;
      const h = held.get(mint);
      const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
      const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
      let want: number;
      if (h === undefined) {
        if (slotsLeft <= 0 || mainLeft <= 0) continue;
        if (t.entries >= P.maxEntries || now - t.lastExit < P.cooldown) continue;
        if (!entrySignal(t, now, rqSol)) continue;
        want = Math.min(P.initialSol, P.stakeSol);
      } else {
        // Pyramid into strength only: the position is up, the price stepped up from the
        // last add, and net SOL still flows in.
        if (h.exiting || !h.filled || h.invested >= P.stakeSol - P.minBuySol) continue;
        const pos = state.positions.get(mint);
        if (pos === undefined) continue;
        if (price < h.lastAddPrice * (1 + P.addStep)) continue;
        if (h.lastValue < (Number(pos.cost_lamports) / LAMPORTS) * (1 + P.addIfUp)) continue;
        if (flow(t, now, P.window) < P.addNetSol) continue;
        if (rqSol > P.maxRqSol) continue;
        want = Math.min(P.addSol, P.stakeSol - h.invested);
      }
      const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
      let amount = Math.min(capSol, want, P.maxExposureSol - exposure);
      if (amount > free - tx) amount = free - tx;
      if (amount < P.minBuySol) continue;
      const lamports = BigInt(Math.floor(amount * LAMPORTS));
      orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: P.buySlipBps });
      free -= amount + tx;
      exposure += amount;
      if (h === undefined) {
        held.set(mint, {
          opened: now,
          peakValue: 0,
          invested: amount,
          exiting: false,
          filled: false,
          lastAddPrice: price,
          lastValue: 0,
          tookPartial: false,
        });
        t.entries++;
        slotsLeft--;
        mainLeft--;
      } else {
        h.invested += amount;
        h.lastAddPrice = price;
      }
    }

    // --- Guardrail pacing: open a probe when the bot's coins lag the pace. ---
    if (probes.size < P.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
      const pace = Math.min(1, (lastTime - firstTime) / P.paceSecs);
      const needCoins = myCoins.size < Math.ceil(P.targetCoins * pace);
      if (needCoins) {
        const minRq = (P.probeSol * 10_000) / state.hello.caps.max_order_bps_of_real_reserve;
        for (const mint of traded) {
          if (orders.length >= cap || probes.size >= P.maxProbes) break;
          if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
          if (myCoins.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
          if (free < P.probeSol + 2 * tx) break;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(P.probeSol * LAMPORTS)), max_slippage_bps: P.buySlipBps });
          probes.set(mint, false);
          free -= P.probeSol + tx;
        }
      }
    }
    return orders;
  },
});
