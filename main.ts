// Pump.fun 6H Paper Bot — momentum pyramid with fee-aware exits.
// Deterministic paper-trading bot for the agent-fun/replay/v2 protocol.
// See README.md for the strategy. Skeleton: full strategy lands in the next commit.

import { runBot, type OrderInput } from './vendor/makefun-bot.ts';

await runBot({
  onBatch(_state, _batch): OrderInput[] {
    return [];
  },
});
