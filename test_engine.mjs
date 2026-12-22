import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// Engine under test is a classic script: evaluate it in this context and
// read the global it publishes, exactly as the browser page does.
const engineSource = readFileSync(new URL("./game/engine.js", import.meta.url), "utf8");
vm.runInThisContext(engineSource);
const BA = globalThis.BotArena;

const stubBot = (name, fn) => ({ name, bid: fn });
const alwaysPass = (name) => stubBot(name, () => null);

test("published constants match the spec", () => {
  assert.equal(BA.ORDERS_PER_DUEL, 30);
  assert.equal(BA.START_CAPACITY, 24);
  assert.equal(BA.COST_PER_UNIT, 3);
  for (const key of ["makeOrders", "bidValidity", "runLeg", "runDuel",
                     "roundRobin", "compareVersions", "hashString"]) {
    assert.equal(typeof BA[key], "function", key);
  }
  assert.ok(Array.isArray(BA.BOTS));
  assert.equal(typeof BA.TAKTIK_V2.bid, "function");
});

test("makeOrders: 30 orders, size 1..5, ceiling 8..28, seeded and deterministic", () => {
  const first = BA.makeOrders("alpha");
  const repeat = BA.makeOrders("alpha");
  const other = BA.makeOrders("beta");
  assert.equal(first.length, 30);
  assert.deepEqual(first, repeat);
  assert.notDeepEqual(first, other);
  first.forEach((order, i) => {
    assert.equal(order.index, i);
    assert.ok(Number.isInteger(order.size) && order.size >= 1 && order.size <= 5);
    assert.ok(Number.isInteger(order.ceiling) && order.ceiling >= 8 && order.ceiling <= 28);
  });
  // Numeric seeds coerce the same way their string form does.
  assert.deepEqual(BA.makeOrders(42), BA.makeOrders("42"));
});

test("hashString is deterministic and returns a uint32", () => {
  assert.equal(BA.hashString("BotArena"), BA.hashString("BotArena"));
  assert.notEqual(BA.hashString("BotArena"), BA.hashString("BotArena!"));
  const h = BA.hashString("anything");
  assert.ok(Number.isInteger(h) && h >= 0 && h <= 0xffffffff);
});

test("bidValidity boundaries: cost, ceiling, integer, capacity, pass", () => {
  const order = { size: 2, ceiling: 20 }; // total cost 6
  assert.equal(BA.bidValidity(6, order, 24).valid, false, "bid equal to cost earns nothing");
  assert.equal(BA.bidValidity(7, order, 24).valid, true, "cost+1 is the cheapest legal bid");
  assert.equal(BA.bidValidity(20, order, 24).valid, true, "bid at the ceiling is legal");
  assert.equal(BA.bidValidity(21, order, 24).valid, false, "above the ceiling");
  assert.equal(BA.bidValidity(5, order, 24).valid, false, "below cost");
  assert.equal(BA.bidValidity(7.5, order, 24).valid, false, "non-integer");
  assert.equal(BA.bidValidity("7", order, 24).valid, false, "string is not an integer bid");
  assert.equal(BA.bidValidity(NaN, order, 24).valid, false, "NaN");
  assert.equal(BA.bidValidity(7, order, 1).valid, false, "capacity below size");
  assert.equal(BA.bidValidity(7, order, 2).valid, true, "capacity exactly size is enough");
  assert.equal(BA.bidValidity(null, order, 24).reason, "pass");
  assert.equal(BA.bidValidity(undefined, order, 24).reason, "pass");
  // No legal bid exists when even cost+1 busts the ceiling (size 5, ceiling 8).
  const hopeless = { size: 5, ceiling: 8 };
  assert.equal(BA.bidValidity(16, hopeless, 24).valid, false);
  assert.equal(BA.bidValidity(9, hopeless, 24).valid, false);
});

test("lowest valid bid wins and accounting charges size and bid-minus-cost", () => {
  const orders = [{ index: 0, size: 2, ceiling: 20 }];
  const leg = BA.runLeg(stubBot("High", () => 10), stubBot("Low", () => 9), orders);
  assert.equal(leg.events[0].winnerSeat, 1);
  assert.equal(leg.events[0].why, "lowest valid bid");
  assert.deepEqual(leg.score, [0, 3]); // 9 - 3*2
  assert.deepEqual(leg.capacityLeft, [24, 22]);
  assert.deepEqual(leg.events[0].capacityAfter, [24, 22]);
  assert.deepEqual(leg.events[0].scoreAfter, [0, 3]);
});

test("a single valid bid wins even at a high price; no valid bids means no winner", () => {
  const orders = [{ index: 0, size: 1, ceiling: 12 }];
  const solo = BA.runLeg(stubBot("Solo", () => 12), alwaysPass("Bystander"), orders);
  assert.equal(solo.events[0].winnerSeat, 0);
  assert.equal(solo.events[0].why, "only valid bid");
  assert.deepEqual(solo.score, [9, 0]); // 12 - 3*1

  const silent = BA.runLeg(alwaysPass("A"), alwaysPass("B"), orders);
  assert.equal(silent.events[0].winnerSeat, -1);
  assert.deepEqual(silent.score, [0, 0]);
  assert.deepEqual(silent.capacityLeft, [24, 24]);
});

test("tie priority goes to seat 0, and swapping seats swaps who benefits", () => {
  const orders = [{ index: 0, size: 1, ceiling: 20 }];
  const twinA = stubBot("TwinA", () => 8);
  const twinB = stubBot("TwinB", () => 8);
  const first = BA.runLeg(twinA, twinB, orders);
  assert.equal(first.events[0].winnerSeat, 0);
  assert.equal(first.events[0].why, "equal bids, seat priority");
  const swapped = BA.runLeg(twinB, twinA, orders);
  assert.equal(swapped.events[0].winnerSeat, 0, "TwinB now holds seat 0 and wins the tie");
  assert.deepEqual(swapped.score, [5, 0]);
});

test("an invalid low bid cannot win; a throwing bot is treated as passing", () => {
  const orders = [{ index: 0, size: 2, ceiling: 20 }];
  const cheap = BA.runLeg(stubBot("Cheap", () => 6), stubBot("Fair", () => 15), orders);
  assert.equal(cheap.events[0].winnerSeat, 1, "bid at cost is invalid despite being lowest");
  assert.equal(cheap.events[0].valid[0], false);

  const wild = BA.runLeg(stubBot("Steady", () => 10),
                         stubBot("Boom", () => { throw new Error("crash"); }), orders);
  assert.equal(wild.events[0].winnerSeat, 0);
  assert.equal(wild.events[0].bids[1], null);
  assert.equal(wild.events[0].valid[1], false);

  const bothBad = BA.runLeg(stubBot("Boom", () => { throw new Error("x"); }),
                            stubBot("Over", () => 99), orders);
  assert.equal(bothBad.events[0].winnerSeat, -1);
  assert.deepEqual(bothBad.score, [0, 0]);
});

test("capacity running out blocks later bids for that seat", () => {
  const orders = Array.from({ length: 6 }, (_, i) => ({ index: i, size: 5, ceiling: 28 }));
  const leg = BA.runLeg(stubBot("Greedy", () => 16), alwaysPass("Idle"), orders);
  // Each win spends 5 of 24: four wins leave 4, too little for the fifth order.
  assert.deepEqual(leg.capacityLeft, [4, 24]);
  assert.deepEqual(leg.score, [4, 0]); // (16 - 15) per win
  assert.equal(leg.events[4].winnerSeat, -1);
  assert.equal(leg.events[4].valid[0], false);
});

test("bots receive exactly the six documented state fields, with correct values", () => {
  const seen = [];
  const probe = stubBot("Probe", (state) => { seen.push({ ...state }); return null; });
  const orders = [
    { index: 0, size: 4, ceiling: 25 },
    { index: 1, size: 1, ceiling: 9 }
  ];
  BA.runLeg(probe, alwaysPass("Other"), orders);
  assert.equal(seen.length, 2);
  for (const state of seen) {
    assert.deepEqual(Object.keys(state).sort(),
      ["capacity", "ceiling", "cost", "orderIndex", "ordersLeft", "size"]);
  }
  assert.deepEqual(seen[0], {
    orderIndex: 0, ordersLeft: 2, size: 4, ceiling: 25, capacity: 24, cost: 12
  });
  assert.deepEqual(seen[1], {
    orderIndex: 1, ordersLeft: 1, size: 1, ceiling: 9, capacity: 24, cost: 3
  });
});

test("duel structure: two legs over identical orders, totals follow bot identity", () => {
  const log = BA.runDuel(BA.BOTS[0], BA.BOTS[2], "structure-1");
  assert.equal(log.seed, "structure-1");
  assert.equal(log.botA, "Sprint");
  assert.equal(log.botB, "Taktik");
  assert.equal(log.legs.length, 2);
  for (const leg of log.legs) assert.equal(leg.events.length, 30);
  assert.equal(log.totals[0], log.legs[0].score[0] + log.legs[1].score[1]);
  assert.equal(log.totals[1], log.legs[0].score[1] + log.legs[1].score[0]);
  for (let i = 0; i < 30; i++) {
    assert.equal(log.legs[0].events[i].size, log.legs[1].events[i].size);
    assert.equal(log.legs[0].events[i].ceiling, log.legs[1].events[i].ceiling);
    assert.deepEqual(log.legs[0].events[i].size, log.orders[i].size);
  }
  const expectedWinner = log.totals[0] > log.totals[1] ? "Sprint"
    : log.totals[1] > log.totals[0] ? "Taktik" : "draw";
  assert.equal(log.winner, expectedWinner);
});

test("independent recomputation from events reproduces capacity and score trails", () => {
  for (const seed of ["acct-1", "acct-2", "acct-3", "42"]) {
    const log = BA.runDuel(BA.BOTS[1], BA.BOTS[3], seed);
    for (const leg of log.legs) {
      const cap = [24, 24];
      const score = [0, 0];
      for (const ev of leg.events) {
        if (ev.winnerSeat >= 0) {
          assert.equal(ev.valid[ev.winnerSeat], true);
          assert.ok(ev.bids[ev.winnerSeat] > 3 * ev.size);
          assert.ok(ev.bids[ev.winnerSeat] <= ev.ceiling);
          cap[ev.winnerSeat] -= ev.size;
          score[ev.winnerSeat] += ev.bids[ev.winnerSeat] - 3 * ev.size;
        }
        assert.deepEqual(ev.capacityAfter, cap);
        assert.deepEqual(ev.scoreAfter, score);
        assert.ok(cap[0] >= 0 && cap[1] >= 0, "capacity never goes negative");
      }
      assert.deepEqual(leg.score, score);
      assert.deepEqual(leg.capacityLeft, cap);
    }
  }
});

test("determinism: same seed and bots reproduce the log and its 8-hex hash", () => {
  const a = BA.runDuel(BA.BOTS[2], BA.BOTS[3], "det-seed");
  const b = BA.runDuel(BA.BOTS[2], BA.BOTS[3], "det-seed");
  assert.deepEqual(a, b);
  assert.match(a.hash, /^[0-9a-f]{8}$/);
  const different = BA.runDuel(BA.BOTS[2], BA.BOTS[3], "det-seed-2");
  assert.notEqual(a.hash, different.hash);
});

test("draw when both bots always pass", () => {
  const log = BA.runDuel(alwaysPass("Alpha"), alwaysPass("Beta"), "draw-1");
  assert.deepEqual(log.totals, [0, 0]);
  assert.equal(log.winner, "draw");
  assert.ok(log.legs.every((leg) => leg.events.every((ev) => ev.winnerSeat === -1)));
});

test("built-in roster: Sprint, Marge, Taktik, Zufall-fix, each fully described", () => {
  assert.deepEqual(BA.BOTS.map((b) => b.name),
    ["Sprint", "Marge", "Taktik", "Zufall-fix"]);
  for (const bot of BA.BOTS) {
    assert.equal(typeof bot.version, "string");
    assert.ok(bot.version.length > 0);
    assert.equal(typeof bot.blurb, "string");
    assert.ok(bot.blurb.length > 0);
    assert.equal(typeof bot.bid, "function");
  }
  assert.equal(BA.TAKTIK_V2.name, "Taktik");
  assert.equal(BA.TAKTIK_V2.version, "v2");
  assert.equal(typeof BA.TAKTIK_V2.blurb, "string");
});

test("built-in bots are pure: same state in, same bid out", () => {
  const states = [
    { orderIndex: 0, ordersLeft: 30, size: 3, ceiling: 20, capacity: 24, cost: 9 },
    { orderIndex: 17, ordersLeft: 13, size: 5, ceiling: 28, capacity: 9, cost: 15 },
    { orderIndex: 29, ordersLeft: 1, size: 1, ceiling: 8, capacity: 2, cost: 3 }
  ];
  for (const bot of [...BA.BOTS, BA.TAKTIK_V2]) {
    for (const state of states) {
      assert.deepEqual(bot.bid(state), bot.bid({ ...state }), bot.name);
    }
  }
});

test("built-in bots pass rather than bid illegally on impossible orders", () => {
  const noCapacity = { orderIndex: 3, ordersLeft: 27, size: 5, ceiling: 28, capacity: 4, cost: 15 };
  const noHeadroom = { orderIndex: 3, ordersLeft: 27, size: 5, ceiling: 8, capacity: 24, cost: 15 };
  for (const bot of [...BA.BOTS, BA.TAKTIK_V2]) {
    assert.equal(bot.bid(noCapacity), null, bot.name + " with too little capacity");
    assert.equal(bot.bid(noHeadroom), null, bot.name + " when cost+1 busts the ceiling");
  }
});

test("Taktik passes on a margin of exactly 1 while more than 10 orders remain", () => {
  const taktik = BA.BOTS.find((b) => b.name === "Taktik");
  // Size 2 costs 6; ceiling 7 leaves margin exactly 1 (one point of profit).
  const thinEarly = { orderIndex: 5, ordersLeft: 11, size: 2, ceiling: 7, capacity: 24, cost: 6 };
  assert.equal(taktik.bid(thinEarly), null, "saves capacity early on a one-point margin");
  // At 10 orders left the saving rule no longer applies: it bids cost+1.
  assert.equal(taktik.bid({ ...thinEarly, ordersLeft: 10 }), 7);
  // A margin of 2 early is not affected by the rule.
  assert.equal(taktik.bid({ ...thinEarly, ceiling: 8 }), 7);
  // The pass is a legal outcome inside a duel too: no invalid bid is recorded.
  const orders = [{ index: 0, size: 2, ceiling: 7 }];
  const leg = BA.runLeg(taktik, stubBot("Rival", () => 7), orders);
  // Probe the seat-0 view Taktik saw is covered above; here just check validity.
  assert.ok(leg.events[0].bids[0] === null || leg.events[0].valid[0]);
});

test("built-in bots never emit an invalid bid across a wide seed sweep, in either seat", () => {
  const opponents = BA.BOTS;
  for (const bot of [...BA.BOTS, BA.TAKTIK_V2]) {
    for (let s = 0; s < 120; s++) {
      const seed = "sweep-" + s;
      // Bot as botA: seat 0 in leg 1, seat 1 in leg 2.
      const asA = BA.runDuel(bot, opponents[s % opponents.length], seed);
      const seatOfA = [0, 1];
      asA.legs.forEach((leg, legIdx) => {
        const seat = seatOfA[legIdx];
        for (const ev of leg.events) {
          if (ev.bids[seat] !== null) {
            assert.equal(ev.valid[seat], true,
              `${bot.name} (${bot.version}) bid ${ev.bids[seat]} on size ${ev.size} ceiling ${ev.ceiling}`);
            assert.ok(Number.isInteger(ev.bids[seat]));
          }
        }
      });
      // Bot as botB: seat 1 in leg 1, seat 0 in leg 2.
      const asB = BA.runDuel(opponents[(s + 1) % opponents.length], bot, seed);
      const seatOfB = [1, 0];
      asB.legs.forEach((leg, legIdx) => {
        const seat = seatOfB[legIdx];
        for (const ev of leg.events) {
          if (ev.bids[seat] !== null) {
            assert.equal(ev.valid[seat], true,
              `${bot.name} (${bot.version}) as B bid ${ev.bids[seat]} on size ${ev.size} ceiling ${ev.ceiling}`);
          }
        }
      });
    }
  }
});

test("round-robin: four bots, six duels each, 3/1/0 points, sorted, deterministic", () => {
  const table = BA.roundRobin(BA.BOTS, "league-1");
  assert.equal(table.length, 4);
  assert.deepEqual(table.map((r) => r.name).sort(),
    ["Marge", "Sprint", "Taktik", "Zufall-fix"]);
  let totalPoints = 0;
  for (const row of table) {
    assert.equal(row.duels, 6, "3 opponents x 2 seat orders");
    assert.equal(row.wins + row.draws + row.losses, 6);
    assert.equal(row.points, row.wins * 3 + row.draws);
    assert.ok(row.avgScore >= 0);
    assert.equal(row.avgScore, Math.round((row.scoreFor / row.duels) * 100) / 100);
    totalPoints += row.points;
  }
  // Every duel awards 3 points in total (3+0, or 1+1), and there are 12 duels.
  assert.equal(totalPoints, 36);
  for (let i = 1; i < table.length; i++) {
    assert.ok(table[i - 1].points > table[i].points ||
      (table[i - 1].points === table[i].points && table[i - 1].avgScore >= table[i].avgScore),
      "rows sorted by points then average score");
  }
  assert.deepEqual(BA.roundRobin(BA.BOTS, "league-1"), table);
});

test("round-robin winner of a duel is credited consistently for both bots", () => {
  const table = BA.roundRobin(BA.BOTS, "league-2");
  const totalWins = table.reduce((n, r) => n + r.wins, 0);
  const totalLosses = table.reduce((n, r) => n + r.losses, 0);
  assert.equal(totalWins, totalLosses);
});

test("version comparison: rows, diffs, and changed orders; self-compare is a no-op", () => {
  const opponents = BA.BOTS.filter((b) => b.name !== "Taktik");
  assert.equal(opponents.length, 3);
  const result = BA.compareVersions(BA.BOTS[2], BA.TAKTIK_V2, opponents, ["cmp-a", "cmp-b"]);
  assert.equal(result.rows.length, 6);
  for (const row of result.rows) {
    assert.equal(row.diff, row.yScore - row.xScore);
    assert.ok(opponents.some((o) => o.name === row.opponent));
    assert.ok(["cmp-a", "cmp-b"].includes(row.seed));
  }
  for (const chg of result.changedOrders) {
    assert.ok(chg.leg === 1 || chg.leg === 2);
    assert.ok(chg.order >= 0 && chg.order < 30);
    assert.ok(Array.isArray(chg.xBids) && chg.xBids.length === 2);
    assert.ok(Array.isArray(chg.yBids) && chg.yBids.length === 2);
  }
  const self = BA.compareVersions(BA.BOTS[2], BA.BOTS[2], opponents, ["cmp-a"]);
  assert.equal(self.changedOrders.length, 0);
  assert.ok(self.rows.every((r) => r.diff === 0 && r.xScore === r.yScore));
});

test("Taktik v1 and v2 actually diverge somewhere on shared seeds", () => {
  const opponents = BA.BOTS.filter((b) => b.name !== "Taktik");
  const result = BA.compareVersions(BA.BOTS[2], BA.TAKTIK_V2, opponents,
    ["cmp-1", "cmp-2", "cmp-3"]);
  assert.ok(result.changedOrders.length > 0, "v2 should change at least one order");
});
