// Surge Pyramid — deterministic momentum paper-trading bot for pump.fun bonding curves.
// See strategy.ts for the design and README.md for the summary. Runs as `node main.ts`
// on Node 22.18+ (the grader runs Node 22.23.4); erasable TypeScript, zero dependencies.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy } from './strategy.ts';

await runBot(createStrategy());
