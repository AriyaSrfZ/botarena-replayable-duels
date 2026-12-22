import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const src = readFileSync(new URL("./game/engine.js", import.meta.url), "utf8");
vm.runInThisContext(src);
const BA = globalThis.BotArena;
const bot = (name, fn) => ({ name, bid: fn });

test("orders: 30, size 1-5, ceiling 8-28, deterministic per seed", () => {
  const a = BA.makeOrders("s1"), b = BA.makeOrders("s1"), c = BA.makeOrders("s2");
  assert.equal(a.length, 30);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  for (const o of a) {
    assert.ok(o.size >= 1 && o.size <= 5);
    assert.ok(o.ceiling >= 8 && o.ceiling <= 28);
  }
});

test("bid validity: cost boundary, ceiling boundary, integer, capacity, pass", () => {
  const o = { size: 2, ceiling: 20 }; // cost 6
  assert.equal(BA.bidValidity(6, o, 24).valid, false);   // at cost
  assert.equal(BA.bidValidity(7, o, 24).valid, true);    // cost+1
  assert.equal(BA.bidValidity(20, o, 24).valid, true);   // at ceiling
  assert.equal(BA.bidValidity(21, o, 24).valid, false);  // above ceiling
  assert.equal(BA.bidValidity(7.5, o, 24).valid, false);
  assert.equal(BA.bidValidity(7, o, 1).valid, false);    // capacity < size
  assert.equal(BA.bidValidity(null, o, 24).reason, "pass");
});

test("lowest valid bid wins; winner pays capacity, earns bid-cost", () => {
  const orders = [{ index: 0, size: 2, ceiling: 20 }];
  const leg = BA.runLeg(bot("A", () => 10), bot("B", () => 9), orders);
  assert.equal(leg.events[0].winnerSeat, 1);
  assert.deepEqual(leg.score, [0, 3]);        // 9 - 6
  assert.deepEqual(leg.capacityLeft, [24, 22]);
});

test("equal bids: seat priority; swapped leg flips the priority seat", () => {
  const orders = [{ index: 0, size: 1, ceiling: 20 }];
  const a = bot("A", () => 8), b = bot("B", () => 8);
  assert.equal(BA.runLeg(a, b, orders).events[0].winnerSeat, 0);
  assert.equal(BA.runLeg(b, a, orders).events[0].winnerSeat, 0); // now B is seat 0
});

test("invalid bid cannot win even when lower; throwing bot passes", () => {
  const orders = [{ index: 0, size: 2, ceiling: 20 }];
  const leg = BA.runLeg(bot("A", () => 6), bot("B", () => 15), orders);
  assert.equal(leg.events[0].winnerSeat, 1);
  const leg2 = BA.runLeg(bot("A", () => { throw new Error("x"); }),
                         bot("B", () => null), orders);
  assert.equal(leg2.events[0].winnerSeat, -1);
  assert.deepEqual(leg2.score, [0, 0]);
});

test("duel: two legs, same orders, totals = sum of leg scores per bot", () => {
  const log = BA.runDuel(BA.BOTS[0], BA.BOTS[2], "duel-1");
  assert.equal(log.legs.length, 2);
  assert.equal(log.legs[0].events.length, 30);
  assert.equal(log.legs[1].events.length, 30);
  assert.equal(log.totals[0], log.legs[0].score[0] + log.legs[1].score[1]);
  assert.equal(log.totals[1], log.legs[0].score[1] + log.legs[1].score[0]);
  for (let i = 0; i < 30; i++) {
    assert.equal(log.legs[0].events[i].size, log.legs[1].events[i].size);
    assert.equal(log.legs[0].events[i].ceiling, log.legs[1].events[i].ceiling);
  }
});

test("accounting recomputed independently from events matches engine", () => {
  for (const seed of ["a", "b", "c", "seed-42"]) {
    const log = BA.runDuel(BA.BOTS[1], BA.BOTS[3], seed);
    for (const leg of log.legs) {
      const cap = [24, 24], score = [0, 0];
      for (const e of leg.events) {
        if (e.winnerSeat >= 0) {
          cap[e.winnerSeat] -= e.size;
          score[e.winnerSeat] += e.bids[e.winnerSeat] - 3 * e.size;
          assert.ok(e.bids[e.winnerSeat] > 3 * e.size);
          assert.ok(e.bids[e.winnerSeat] <= e.ceiling);
        }
        assert.deepEqual(e.capacityAfter, cap);
        assert.deepEqual(e.scoreAfter, score);
        assert.ok(cap[0] >= 0 && cap[1] >= 0);
      }
      assert.deepEqual(leg.score, score);
    }
  }
});

test("determinism: same seed+bots identical log and hash; hash is 8 hex", () => {
  const x = BA.runDuel(BA.BOTS[2], BA.BOTS[3], "det-1");
  const y = BA.runDuel(BA.BOTS[2], BA.BOTS[3], "det-1");
  assert.deepEqual(x, y);
  assert.match(x.hash, /^[0-9a-f]{8}$/);
  const z = BA.runDuel(BA.BOTS[2], BA.BOTS[3], "det-2");
  assert.notEqual(x.hash, z.hash);
});

test("four built-in bots: names, deterministic, never bid invalidly", () => {
  assert.deepEqual(BA.BOTS.map(b => b.name),
    ["Sprint", "Marge", "Taktik", "Zufall-fix"]);
  for (const b of BA.BOTS) {
    for (let seed = 0; seed < 200; seed++) {
      const log = BA.runDuel(b, BA.BOTS[0], "sweep-" + seed);
      for (const leg of log.legs) for (const e of leg.events) {
        e.bids.forEach((bid, seat) => {
          if (bid !== null && e.valid[seat]) assert.ok(Number.isInteger(bid));
        });
      }
      // bot under test must never produce an invalid non-pass bid
      const mine = log.legs[0].events; // bot is seat 0 in leg 1
      for (const e of mine) {
        if (e.bids[0] !== null) assert.equal(e.valid[0], true,
          `${b.name} invalid bid ${e.bids[0]} size ${e.size} ceiling ${e.ceiling}`);
      }
    }
  }
});

test("round-robin: every pair both seat orders, points 3/1/0 add up", () => {
  const table = BA.roundRobin(BA.BOTS, "league-1");
  assert.equal(table.length, 4);
  for (const r of table) {
    assert.equal(r.duels, 6); // 3 opponents x 2 seat orders (as bot A)
    assert.equal(r.wins + r.draws + r.losses, 6);
    assert.equal(r.points, r.wins * 3 + r.draws);
    assert.ok(r.avgScore >= 0);
  }
  const again = BA.roundRobin(BA.BOTS, "league-1");
  assert.deepEqual(table, again);
});

test("version comparison: same opponents/seeds, diffs and changed orders", () => {
  const opps = BA.BOTS.filter(b => b.name !== "Taktik");
  const res = BA.compareVersions(BA.BOTS[2], BA.TAKTIK_V2, opps, ["cmp-1", "cmp-2"]);
  assert.equal(res.rows.length, 6);
  for (const r of res.rows) assert.equal(r.diff, r.yScore - r.xScore);
  const same = BA.compareVersions(BA.BOTS[2], BA.BOTS[2], opps, ["cmp-1"]);
  assert.equal(same.changedOrders.length, 0);
  assert.ok(same.rows.every(r => r.diff === 0));
});

test("draw when totals equal (both always pass)", () => {
  const log = BA.runDuel(bot("A", () => null), bot("B", () => null), "draw-1");
  assert.deepEqual(log.totals, [0, 0]);
  assert.equal(log.winner, "draw");
});
