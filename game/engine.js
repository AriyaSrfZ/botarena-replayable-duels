"use strict";
/*
 * BotArena core rules, as a classic browser script (window.BotArena) that
 * also loads under Node's vm for the test suite. Pure computation only:
 * no DOM, no network, no ambient randomness, no clock.
 *
 * Duel shape: 30 orders; size 1..5; ceiling 8..28; each seat starts with
 * 24 capacity; transporting an order costs 3 per unit. A bid must be an
 * integer strictly above total cost, no higher than the ceiling, and the
 * bidder must hold enough capacity. Lowest valid bid wins, ties favour
 * seat 0. The winner pays `size` capacity and banks `bid - cost`.
 * A duel plays the identical order list twice, seats swapped.
 */
(function (host) {
  const ORDER_COUNT = 30;
  const START_CAPACITY = 24;
  const COST_PER_UNIT = 3;

  /* String -> uint32. Djb2-style accumulation with a final mix, stable
   * across engines because it only uses 32-bit integer arithmetic. */
  function hashString(text) {
    const s = String(text);
    let h = 5381;
    for (let i = 0; i < s.length; i++) {
      h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    }
    h ^= h >>> 16;
    h = Math.imul(h, 0x7feb352d);
    h ^= h >>> 15;
    return h >>> 0;
  }

  /* Small deterministic PRNG (splitmix32 expansion + xorshift step). */
  function prng(seedText) {
    let state = hashString(seedText) | 0;
    return function next() {
      state = (state + 0x9e3779b9) | 0;
      let z = state;
      z = Math.imul(z ^ (z >>> 16), 0x21f0aaad);
      z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
      z ^= z >>> 15;
      return (z >>> 0) / 4294967296;
    };
  }

  function makeOrders(seed) {
    const rand = prng("orders#" + String(seed));
    const list = [];
    for (let i = 0; i < ORDER_COUNT; i++) {
      list.push({
        index: i,
        size: 1 + Math.floor(rand() * 5),
        ceiling: 8 + Math.floor(rand() * 21)
      });
    }
    return list;
  }

  function bidValidity(bid, order, capacity) {
    if (bid === null || bid === undefined) return { valid: false, reason: "pass" };
    if (!Number.isInteger(bid)) return { valid: false, reason: "not-integer" };
    if (capacity < order.size) return { valid: false, reason: "capacity" };
    if (bid <= COST_PER_UNIT * order.size) return { valid: false, reason: "at-or-below-cost" };
    if (bid > order.ceiling) return { valid: false, reason: "above-ceiling" };
    return { valid: true, reason: "valid" };
  }

  function runLeg(seatZeroBot, seatOneBot, orders) {
    const contenders = [seatZeroBot, seatOneBot];
    const capLeft = [START_CAPACITY, START_CAPACITY];
    const points = [0, 0];
    const events = [];

    orders.forEach(function (order, pos) {
      const bids = [null, null];
      const legal = [false, false];
      const notes = ["", ""];

      contenders.forEach(function (bot, seat) {
        // Bots see only their own situation on this order.
        const view = {
          orderIndex: pos,
          ordersLeft: orders.length - pos,
          size: order.size,
          ceiling: order.ceiling,
          capacity: capLeft[seat],
          cost: COST_PER_UNIT * order.size
        };
        let offered;
        try {
          offered = bot.bid(view);
        } catch (err) {
          offered = null;
        }
        bids[seat] = offered === undefined ? null : offered;
        const verdict = bidValidity(bids[seat], order, capLeft[seat]);
        legal[seat] = verdict.valid;
        notes[seat] = verdict.reason;
      });

      let victor = -1;
      let explanation = "no valid bid";
      if (legal[0] && legal[1]) {
        if (bids[0] <= bids[1]) {
          victor = 0;
          explanation = bids[0] === bids[1] ? "equal bids, seat priority" : "lowest valid bid";
        } else {
          victor = 1;
          explanation = "lowest valid bid";
        }
      } else if (legal[0] || legal[1]) {
        victor = legal[0] ? 0 : 1;
        explanation = "only valid bid";
      }

      if (victor !== -1) {
        capLeft[victor] -= order.size;
        points[victor] += bids[victor] - COST_PER_UNIT * order.size;
      }

      events.push({
        index: pos,
        size: order.size,
        ceiling: order.ceiling,
        bids: bids.slice(),
        valid: legal.slice(),
        reasons: notes.slice(),
        winnerSeat: victor,
        why: explanation,
        capacityAfter: capLeft.slice(),
        scoreAfter: points.slice()
      });
    });

    return { events: events, score: points.slice(), capacityLeft: capLeft.slice() };
  }

  function eightHex(value) {
    return ("00000000" + value.toString(16)).slice(-8);
  }

  function runDuel(firstBot, secondBot, seed) {
    const orderList = makeOrders(seed);
    const opener = runLeg(firstBot, secondBot, orderList);
    const rematch = runLeg(secondBot, firstBot, orderList);
    // Totals belong to bots, so the rematch leg's seat scores swap back.
    const totals = [
      opener.score[0] + rematch.score[1],
      opener.score[1] + rematch.score[0]
    ];
    const record = {
      seed: String(seed),
      botA: firstBot.name,
      botB: secondBot.name,
      orders: orderList,
      legs: [opener, rematch],
      totals: totals,
      winner: totals[0] === totals[1] ? "draw" : totals[0] > totals[1] ? firstBot.name : secondBot.name,
      hash: ""
    };
    const fingerprint = JSON.stringify(record.legs.map(function (leg) {
      return leg.events.map(function (ev) {
        return [ev.size, ev.ceiling, ev.bids, ev.valid, ev.winnerSeat, ev.capacityAfter, ev.scoreAfter];
      });
    }));
    record.hash = eightHex(hashString(record.seed + "|" + record.botA + "|" + record.botB + "|" + fingerprint));
    return record;
  }

  /* Final guard used by every built-in bot: never emit a bid the engine
   * would reject. Raises to just above cost when possible, else passes. */
  function safeBid(view, wanted) {
    if (!Number.isInteger(wanted)) return null;
    if (view.capacity < view.size) return null;
    let price = wanted;
    if (price <= view.cost) price = view.cost + 1;
    if (price > view.ceiling || price <= view.cost) return null;
    return price;
  }

  function ordersLeftOf(view) {
    return Number.isInteger(view.ordersLeft) && view.ordersLeft > 0 ? view.ordersLeft : ORDER_COUNT;
  }

  const sprintBot = {
    name: "Sprint",
    version: "v1",
    blurb: "Chases volume at cost+1 until its capacity runs out.",
    bid: function (view) {
      return safeBid(view, view.cost + 1);
    }
  };

  const margeBot = {
    name: "Marge",
    version: "v1",
    blurb: "Holds out near the ceiling and skips orders with a thin margin.",
    bid: function (view) {
      if (view.ceiling - view.cost < 6) return null;
      return safeBid(view, view.ceiling - 1);
    }
  };

  function taktikPrice(view, reserveFloor) {
    const left = ordersLeftOf(view);
    // Mean order size is 3, so this estimates demand still to come.
    const pressure = view.capacity / Math.max(1, left * 3);
    let markup;
    if (pressure >= 0.7) markup = 1;
    else if (pressure >= 0.35) markup = 3;
    else markup = 6;
    if (reserveFloor > 0 && left > 8 && view.capacity - view.size < reserveFloor) return null;
    if (pressure < 0.25 && view.ceiling - view.cost < 8) return null;
    return safeBid(view, view.cost + markup);
  }

  const taktikBot = {
    name: "Taktik",
    version: "v1",
    blurb: "Prices by remaining capacity against orders still to come.",
    bid: function (view) {
      // A ceiling only one point above cost earns a single point for the
      // capacity spent. While many orders remain, pass and save that
      // capacity for richer orders still to come.
      if (view.ceiling - view.cost === 1 && ordersLeftOf(view) > 10) return null;
      return taktikPrice(view, 0);
    }
  };

  /* v2 differs from v1 in two visible ways: it keeps a capacity reserve
   * while many orders remain, and it demands a premium on large orders. */
  const taktikV2Bot = {
    name: "Taktik",
    version: "v2",
    blurb: "Taktik v2: reserves capacity early and charges a premium on big orders.",
    bid: function (view) {
      const reserved = taktikPrice(view, 7);
      if (reserved === null) return null;
      if (view.size >= 4) return safeBid(view, reserved + 2);
      return reserved;
    }
  };

  const zufallBot = {
    name: "Zufall-fix",
    version: "v1",
    blurb: "Pseudo-random valid bid derived deterministically from the order view.",
    bid: function (view) {
      const rand = prng(
        "zufall-fix|" + view.orderIndex + "|" + view.ordersLeft + "|" +
        view.size + "|" + view.ceiling + "|" + view.capacity + "|" + view.cost
      );
      if (rand() < 0.15) return null;
      const floor = view.cost + 1;
      if (floor > view.ceiling || view.capacity < view.size) return null;
      const span = view.ceiling - floor + 1;
      return safeBid(view, floor + Math.floor(rand() * span));
    }
  };

  const BOTS = [sprintBot, margeBot, taktikBot, zufallBot];

  function roundRobin(squad, seed) {
    const rows = squad.map(function (bot) {
      return {
        name: bot.name, wins: 0, draws: 0, losses: 0,
        points: 0, scoreFor: 0, duels: 0, avgScore: 0
      };
    });
    for (let i = 0; i < squad.length; i++) {
      for (let j = 0; j < squad.length; j++) {
        if (i === j) continue;
        const duel = runDuel(squad[i], squad[j], String(seed) + ":" + i + "-vs-" + j);
        const pairings = [
          [i, duel.totals[0], duel.totals[1]],
          [j, duel.totals[1], duel.totals[0]]
        ];
        pairings.forEach(function (entry) {
          const row = rows[entry[0]];
          row.duels += 1;
          row.scoreFor += entry[1];
          if (entry[1] > entry[2]) { row.wins += 1; row.points += 3; }
          else if (entry[1] === entry[2]) { row.draws += 1; row.points += 1; }
          else { row.losses += 1; }
        });
      }
    }
    rows.forEach(function (row) {
      row.avgScore = row.duels === 0 ? 0 : Math.round((row.scoreFor / row.duels) * 100) / 100;
    });
    return rows.sort(function (a, b) {
      return b.points - a.points || b.avgScore - a.avgScore;
    });
  }

  function compareVersions(versionX, versionY, opponents, seeds) {
    const comparisonRows = [];
    const divergences = [];
    opponents.forEach(function (opponent) {
      seeds.forEach(function (seed) {
        const duelX = runDuel(versionX, opponent, seed);
        const duelY = runDuel(versionY, opponent, seed);
        comparisonRows.push({
          opponent: opponent.name,
          seed: String(seed),
          xScore: duelX.totals[0],
          yScore: duelY.totals[0],
          diff: duelY.totals[0] - duelX.totals[0]
        });
        duelX.legs.forEach(function (legX, legPos) {
          const legY = duelY.legs[legPos];
          legX.events.forEach(function (eventX, orderPos) {
            const eventY = legY.events[orderPos];
            const sameBids = JSON.stringify(eventX.bids) === JSON.stringify(eventY.bids);
            if (!sameBids || eventX.winnerSeat !== eventY.winnerSeat) {
              divergences.push({
                opponent: opponent.name,
                seed: String(seed),
                leg: legPos + 1,
                order: orderPos,
                xBids: eventX.bids.slice(),
                yBids: eventY.bids.slice(),
                xWinnerSeat: eventX.winnerSeat,
                yWinnerSeat: eventY.winnerSeat
              });
            }
          });
        });
      });
    });
    return { rows: comparisonRows, changedOrders: divergences };
  }

  host.BotArena = {
    ORDERS_PER_DUEL: ORDER_COUNT,
    START_CAPACITY: START_CAPACITY,
    COST_PER_UNIT: COST_PER_UNIT,
    makeOrders: makeOrders,
    bidValidity: bidValidity,
    runLeg: runLeg,
    runDuel: runDuel,
    roundRobin: roundRobin,
    compareVersions: compareVersions,
    BOTS: BOTS,
    TAKTIK_V2: taktikV2Bot,
    hashString: hashString
  };
})(typeof window !== "undefined" ? window : globalThis);
