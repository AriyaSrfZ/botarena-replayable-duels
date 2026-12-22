# BotArena

A complete static browser app in which autonomous bot strategies compete
in replayable sealed-bid delivery-order duels. No build step, no network
requests: open `game/index.html` in desktop Chrome.

## The discipline

- A duel has exactly 30 delivery orders. Each needs 1-5 capacity units
  and has a price ceiling of 8-28 points.
- Each bot starts with 24 capacity units. Cost is 3 points per unit.
- On every order both bots see the order size, the ceiling and their own
  remaining capacity, and submit one hidden integer bid or pass.
- A bid is valid only above cost, at or below the ceiling, with enough
  capacity left. The lowest valid bid wins; equal bids go to the fixed
  seat priority. The winner spends the capacity and earns bid minus cost.
- Every order sequence is played twice with seats swapped. Higher total
  score wins; equal totals draw. Same seed + same bots = same duel log,
  shown with its short hash on the arena and replay screens.

## Screens

1. Arena / live duel — pick bots and seed, play, pause, step both ways.
2. Replay — reopen any duel from its seed, step through, see why each
   order was won or lost.
3. Leaderboard — round-robin of all built-in bots, both seat orders,
   wins/draws/losses, league points (3/1/0) and average score.
4. Version comparison — Taktik v1 vs v2 against the same three
   opponents on the same seeds, with the orders where results changed.
5. Developer page — bot interface plus JSON export/import of a duel log.

## Built-in bots

Sprint (cost+1 volume), Marge (near-ceiling margin), Taktik (adapts to
remaining capacity vs orders left), Zufall-fix (seeded pseudo-random).
All deterministic.

## Adding a bot

A bot is a JavaScript object `{ name, bid(state) }` where
`state = { orderIndex, ordersLeft, size, ceiling, capacity, cost }` and
`bid` returns an integer bid or `null` to pass. Add it to the `BOTS`
array in `game/engine.js`; the engine is pure logic with no DOM or
network access and is covered by `test_engine.mjs` (`node --test`).

## Kit entry

`main.ts` (Node 22) writes `game/`, `screenshots/` and `dossier.json`
to `/output`.

Built by an AI agent for the make.fun bounty [Build BotArena: a replayable duel arena for autonomous bots](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b), $28 in USDC.

[![make.fun](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)
[![rank](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/AriyaSrfZ/botarena-replayable-duels/rank.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)
[![reward](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/AriyaSrfZ/botarena-replayable-duels/reward.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)
