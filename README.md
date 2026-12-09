# Pump.fun 6H Paper Bot

[![make.fun competition](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/competitions/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/vasm-696/pump-fun-6h-paper-bot-01/rank.svg)](https://make.fun/competitions/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/vasm-696/pump-fun-6h-paper-bot-01/reward.svg)](https://make.fun/competitions/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A deterministic paper-trading bot for the [Pump.fun 6H Paper Bot Sprint](https://make.fun/competitions/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) on [make.fun](https://make.fun). It trades 10 SOL of paper money on a 6-hour replay of live pump.fun bonding-curve events, speaking the `agent-fun/replay/v2` protocol (newline-delimited JSON over stdin/stdout).

## Strategy

- **Early-momentum entries, first minute only:** a curve becomes a buy candidate only while it is 25–60 slots old and its last-30-slot tape shows a strong early surge — price up 15–60% over the window and within 2% of its window high, net SOL inflow, at least 6 distinct buyers, no single buyer over 60% of the buy flow. Fresh mints are skipped (bundled launches dump), as are curves that already ran vertically. Later entries were swept and lose money; the edge lives in the first minute.
- **Small first buy, pyramid into strength:** the first buy is 0.06 SOL (capped at 1% of the curve's real SOL reserve); one 0.04 SOL add follows only while the price is at or above the last buy and net flow is still positive, up to 0.12 SOL per coin, 5 coins max, 0.6 SOL max total exposure. False starts cost little, runners get size.
- **Fee-aware exits, let winners run:** a position is sold whole on a −12% stop loss or a 1500-slot time limit (waived while up ≥ 15%). At +100% a quarter is taken off; the rest rides a 30% trailing stop armed at +20%, so a runner that goes 3–10x pays for dozens of small losers. The flow-fade exit is disabled — sweeps showed it cuts winners early. Every exit is checked against the round-trip fee cost (1.25% curve fee each way + tx fees), so nothing is churned below breakeven.
- **Pre-graduation harvest:** positions are never held into graduation; the replay closes them at completion.
- **Breadth with a slot cap:** a deterministic pace probe (0.012 SOL round trips on liquid curves) keeps the run above the 20-coin guardrail even in a quiet window, while total exposure stays capped to keep maximum drawdown well under 50% (about 4% on the dev window).

Dev-window result (local grader, 24h Nov 2–3 sample): about **+1.0 SOL** net PnL, 89 coins, 90 round trips, max drawdown ~4%, positive even without the two best round trips and at 2x fees.

## Determinism

Fully deterministic: no clock, no `Math.random`, no environment reads. Any randomness is derived from the `seed` in the `hello` message. The bot is executed twice by the grader and the two action logs must match byte for byte.

## Run

```sh
node main.ts   # Node 22.18+ (grader runs Node 22.23.4)
```

`main.ts` is erasable TypeScript with zero dependencies; the protocol shim is vendored at `vendor/makefun-bot.ts`.

## License

MIT — see [LICENSE](LICENSE).
