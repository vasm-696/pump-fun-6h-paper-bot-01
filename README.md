# Pump.fun 6H Paper Bot

[![make.fun competition](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/competitions/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/vasm-696/pump-fun-6h-paper-bot-01/rank.svg)](https://make.fun/competitions/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/vasm-696/pump-fun-6h-paper-bot-01/reward.svg)](https://make.fun/competitions/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A deterministic paper-trading bot for the [Pump.fun 6H Paper Bot Sprint](https://make.fun/competitions/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) on [make.fun](https://make.fun). It trades 10 SOL of paper money on a 6-hour replay of live pump.fun bonding-curve events, speaking the `agent-fun/replay/v2` protocol (newline-delimited JSON over stdin/stdout).

## Strategy

- **Early momentum entries:** a curve becomes a buy candidate once it is mature (past a minimum age since its `CreateEvent`) and its recent tape shows accelerating buy pressure — net SOL inflow, several distinct buyers, price rising and sitting near its window high, with more inflow in the newer half of the window than the older half.
- **Small first buy, pyramid into strength:** the first buy is small; later batches add only while the price is at or above the last buy and net SOL still flows in, up to a fixed stake per coin. False starts cost little, runners get size.
- **Fee-aware exits:** a position is sold whole on the first of a stop loss against cost, a trailing stop from its best close value, a fade in net flow, a large single sell, or a time limit. Every exit is checked against the round-trip fee cost (curve fees + tx fees) so tiny positions are never churned at a loss.
- **Pre-graduation harvest:** positions are exited before the curve completes (graduates), never held into migration.
- **Breadth with a slot cap:** at most 5 momentum positions open at once, sized so the bot clears the 20-coin round-trip guardrail with room to spare, while total exposure stays capped to keep maximum drawdown well under 50%.

## Determinism

Fully deterministic: no clock, no `Math.random`, no environment reads. Any randomness is derived from the `seed` in the `hello` message. The bot is executed twice by the grader and the two action logs must match byte for byte.

## Run

```sh
node main.ts   # Node 22.18+ (grader runs Node 22.23.4)
```

`main.ts` is erasable TypeScript with zero dependencies; the protocol shim is vendored at `vendor/makefun-bot.ts`.

## License

MIT — see [LICENSE](LICENSE).
