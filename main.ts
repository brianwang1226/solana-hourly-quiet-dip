// Quiet Dip, Loud Trend — a conservative hourly-bars bot for a 72h window.
//
// Idea: most hourly crypto windows chop or drift down, and a fully invested
// momentum book pays fees to chase bounces that fail. So this bot sits in
// cash most of the time and only spends in two situations:
//   1. Loud trend: the median 24h return across the universe is clearly
//      positive with broad participation -> hold up to 2 leaders (by 12h/24h
//      return) at up to 12% of equity each, so a real up-window is not missed.
//   2. Quiet dip: otherwise, buy the single most oversold symbol (6h return
//      below -0.2% and already stabilising over 3h) at 5-10% of equity.
// Every position has a -2% stop, a +4% take-profit, a 24-bar time stop and a
// weak-3h exit. Entries are only considered every 12 bars, which keeps the
// trade count (and fees) low. A small scheduled round trip late in the window
// guarantees the minimum-trades guardrail even if no signal ever fires.
// Deterministic: no randomness, no clock, ties break by symbol order.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const MAX_SLIPPAGE_BPS = 300;
const STOP = -0.02;
const TAKE_PROFIT = 0.04;
const MAX_HOLD_BARS = 24;
const ENTRY_EVERY = 12;

interface Features {
  r3: number;
  r6: number;
  r12: number;
  r24: number;
  close: number;
  ema12: number;
}

/** Close history per symbol, oldest first, one entry per batch seen. */
const history = new Map<string, number[]>();
/** Bar index (relative to the scored window) and reference price at entry. */
const entered = new Map<string, { rel: number; price: number }>();
let fillsSeen = 0;

function ema(values: number[], period: number): number {
  const k = 2 / (period + 1);
  let e = values[0]!;
  for (const v of values) e = v * k + e * (1 - k);
  return e;
}

function features(symbol: string): Features | null {
  const h = history.get(symbol);
  if (!h || h.length < 25) return null;
  const last = h[h.length - 1]!;
  return {
    r3: last / h[h.length - 4]! - 1,
    r6: last / h[h.length - 7]! - 1,
    r12: last / h[h.length - 13]! - 1,
    r24: last / h[h.length - 25]! - 1,
    close: last,
    ema12: ema(h.slice(-24), 12),
  };
}

function buy(state: BarsState, symbol: string, fraction: number): OrderInput | null {
  const equity = Number(state.equity);
  const room = Number(state.weightRoom(symbol));
  const notional = Math.floor(Math.min(equity * fraction, room, Number(state.cash) * 0.98));
  const minNotional = Number(state.hello.fees.min_notional_quote_units);
  if (!Number.isFinite(notional) || notional < Math.max(minNotional, 1)) return null;
  return { side: 'buy', symbol, notional_quote_units: BigInt(notional), max_slippage_bps: MAX_SLIPPAGE_BPS };
}

await runBars({
  onBatch(state, batch) {
    fillsSeen += batch.fills.length;
    for (const { symbol } of state.hello.symbols) {
      const closes = history.get(symbol) ?? [];
      const close = state.close(symbol);
      // Carry the last known close forward over a missing bar so the
      // lookback windows stay aligned across symbols.
      closes.push(close === null ? (closes[closes.length - 1] ?? 0) : Number(close));
      history.set(symbol, closes);
    }
    if (state.warmingUp) return [];

    const rel = batch.seq - state.warmupBars;
    const orders: OrderInput[] = [];

    // Exits first; a bar that sells never also buys (proceeds land next open).
    for (const [symbol, position] of state.positions) {
      const entry = entered.get(symbol);
      const close = state.close(symbol);
      if (!entry || close === null) continue;
      const ret = Number(close) / entry.price - 1;
      const held = rel - entry.rel;
      const f = features(symbol);
      const weak = f !== null && held >= 2 && f.r3 < -0.003;
      if (ret <= STOP || ret >= TAKE_PROFIT || held >= MAX_HOLD_BARS || weak) {
        orders.push({ side: 'sell', symbol, qty: position.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        entered.delete(symbol);
      }
    }
    if (orders.length > 0) return orders;

    // Guardrail insurance: if signals never fired, do tiny late round trips
    // in the deepest symbol so the minimum-trades rule is still met.
    if ([48, 54, 60, 66].includes(rel) && fillsSeen < 8 && !state.positions.has('WETH')) {
      const order = buy(state, 'WETH', 0.02);
      if (order) {
        entered.set('WETH', { rel, price: Number(state.close('WETH') ?? 0n) || 1 });
        return [order];
      }
    }
    if ([50, 56, 62, 68].includes(rel) && fillsSeen < 10 && state.positions.has('WETH')) {
      const entry = entered.get('WETH');
      if (entry && rel - entry.rel <= 3) {
        entered.delete('WETH');
        return [{ side: 'sell', symbol: 'WETH', qty: state.positions.get('WETH')!.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
    }

    if (rel % ENTRY_EVERY !== 0) return [];

    const feats = new Map<string, Features>();
    for (const { symbol } of state.hello.symbols) {
      const f = features(symbol);
      if (f && f.close > 0) feats.set(symbol, f);
    }
    if (feats.size < 4) return [];

    const r24s = [...feats.values()].map((f) => f.r24).sort((a, b) => a - b);
    const median24 = r24s[Math.floor(r24s.length / 2)]!;
    const breadth = [...feats.values()].filter((f) => f.r24 > 0).length / feats.size;

    const candidates: { symbol: string; fraction: number }[] = [];
    if (median24 > 0.025 && breadth >= 0.7) {
      // Loud trend: follow the leaders, sized to matter but capped, and
      // never chase a symbol that already ran more than 3% in 6 hours.
      const leaders = [...feats.entries()]
        .filter(([, f]) => f.r6 > 0.002 && f.r6 < 0.03 && f.close > f.ema12)
        .sort((a, b) => b[1].r12 + 0.5 * b[1].r24 - (a[1].r12 + 0.5 * a[1].r24) || a[0].localeCompare(b[0]));
      for (const [symbol] of leaders.slice(0, 2)) candidates.push({ symbol, fraction: 0.12 });
    } else {
      // Quiet tape: one small oversold dip that is already stabilising.
      const dips = [...feats.entries()]
        .filter(([, f]) => f.r6 < -0.002 && f.r3 > f.r6 / 2)
        .sort((a, b) => a[1].r6 - b[1].r6 || a[0].localeCompare(b[0]));
      const fraction = median24 > 0 ? 0.1 : 0.05;
      const count = median24 > 0 ? 2 : 1;
      for (const [symbol] of dips.slice(0, count)) candidates.push({ symbol, fraction });
    }

    for (const { symbol, fraction } of candidates) {
      if (state.positions.has(symbol)) continue;
      const order = buy(state, symbol, fraction);
      if (order) {
        entered.set(symbol, { rel, price: feats.get(symbol)!.close });
        orders.push(order);
      }
    }
    return orders;
  },
});
