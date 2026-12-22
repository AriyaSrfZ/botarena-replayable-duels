"use strict";
/* BotArena engine: deterministic sealed-bid delivery-order duels.
   Pure logic, no network, no DOM. Loads as a classic script in the
   browser (global BotArena) and under Node via vm/fs in tests. */
(function (root) {
  var ORDERS_PER_DUEL = 30;
  var START_CAPACITY = 24;
  var COST_PER_UNIT = 3;

  function hashString(s) {
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function rngFor(seed) { return mulberry32(hashString(String(seed))); }

  function makeOrders(seed) {
    var rnd = rngFor("orders:" + seed);
    var orders = [];
    for (var i = 0; i < ORDERS_PER_DUEL; i++) {
      var size = 1 + Math.floor(rnd() * 5);            // 1..5
      var ceiling = 8 + Math.floor(rnd() * 21);        // 8..28
      orders.push({ index: i, size: size, ceiling: ceiling });
    }
    return orders;
  }

  function bidValidity(bid, order, capacity) {
    if (bid === null || bid === undefined) return { valid: false, reason: "pass" };
    if (!Number.isInteger(bid)) return { valid: false, reason: "not-integer" };
    if (capacity < order.size) return { valid: false, reason: "capacity" };
    if (bid <= COST_PER_UNIT * order.size) return { valid: false, reason: "at-or-below-cost" };
    if (bid > order.ceiling) return { valid: false, reason: "above-ceiling" };
    return { valid: true, reason: "valid" };
  }

  /* One leg: botSeat0 has tie priority. state exposes only what the
     brief allows a bot to see: order size, ceiling, own capacity,
     plus order index / orders left. */
  function runLeg(botSeat0, botSeat1, orders) {
    var cap = [START_CAPACITY, START_CAPACITY];
    var score = [0, 0];
    var bots = [botSeat0, botSeat1];
    var events = [];
    for (var i = 0; i < orders.length; i++) {
      var o = orders[i];
      var bids = [null, null], valid = [false, false], reasons = ["", ""];
      for (var s = 0; s < 2; s++) {
        var state = {
          orderIndex: i, ordersLeft: orders.length - i,
          size: o.size, ceiling: o.ceiling,
          capacity: cap[s], cost: COST_PER_UNIT * o.size
        };
        var bid;
        try { bid = bots[s].bid(state); } catch (e) { bid = null; }
        bids[s] = (bid === undefined ? null : bid);
        var v = bidValidity(bids[s], o, cap[s]);
        valid[s] = v.valid; reasons[s] = v.reason;
      }
      var winner = -1, why = "no valid bid";
      if (valid[0] && valid[1]) {
        if (bids[0] < bids[1]) { winner = 0; why = "lowest valid bid"; }
        else if (bids[1] < bids[0]) { winner = 1; why = "lowest valid bid"; }
        else { winner = 0; why = "equal bids, seat priority"; }
      } else if (valid[0]) { winner = 0; why = "only valid bid"; }
      else if (valid[1]) { winner = 1; why = "only valid bid"; }
      if (winner >= 0) {
        cap[winner] -= o.size;
        score[winner] += bids[winner] - COST_PER_UNIT * o.size;
      }
      events.push({
        index: i, size: o.size, ceiling: o.ceiling,
        bids: bids, valid: valid, reasons: reasons,
        winnerSeat: winner, why: why,
        capacityAfter: cap.slice(), scoreAfter: score.slice()
      });
    }
    return { events: events, score: score, capacityLeft: cap };
  }

  function logHash(log) {
    var slim = JSON.stringify(log.legs.map(function (l) {
      return l.events.map(function (e) {
        return [e.size, e.ceiling, e.bids, e.winnerSeat, e.scoreAfter];
      });
    }));
    return ("0000000" + hashString(log.seed + "|" + slim).toString(16)).slice(-8);
  }

  /* Full duel: same order sequence twice, seats swapped in leg 2.
     Totals are per bot (A/B identity), not per seat. */
  function runDuel(botA, botB, seed) {
    var orders = makeOrders(seed);
    var leg1 = runLeg(botA, botB, orders);
    var leg2 = runLeg(botB, botA, orders);
    var totals = [leg1.score[0] + leg2.score[1], leg1.score[1] + leg2.score[0]];
    var log = {
      seed: String(seed), botA: botA.name, botB: botB.name,
      orders: orders, legs: [leg1, leg2], totals: totals,
      winner: totals[0] > totals[1] ? botA.name
            : totals[1] > totals[0] ? botB.name : "draw"
    };
    log.hash = logHash(log);
    return log;
  }

  function clampBid(state, bid) {
    if (state.capacity < state.size) return null;
    if (bid <= state.cost) bid = state.cost + 1;
    if (bid > state.ceiling) return null;
    return bid;
  }

  var BOTS = [
    { name: "Sprint", version: "v1", blurb: "Bids cost+1 to win volume while capacity lasts.",
      bid: function (s) { return clampBid(s, s.cost + 1); } },
    { name: "Marge", version: "v1", blurb: "Bids near the ceiling; passes on thin margin.",
      bid: function (s) {
        if (s.ceiling - s.cost < 6) return null;
        return clampBid(s, s.ceiling - 1);
      } },
    { name: "Taktik", version: "v1", blurb: "Adapts margin to remaining capacity vs orders left.",
      bid: function (s) {
        var demand = s.ordersLeft * 3; // expected remaining size sum ~3/order
        var scarcity = demand > 0 ? s.capacity / demand : 1;
        var margin = scarcity > 0.8 ? 1 : scarcity > 0.45 ? 3 : 6;
        if (s.capacity < s.size) return null;
        if (scarcity <= 0.2 && s.ceiling - s.cost < 8) return null;
        return clampBid(s, s.cost + margin);
      } },
    { name: "Zufall-fix", version: "v1", blurb: "Seeded pseudo-random bid in the valid range, sometimes passes.",
      bid: function (s) {
        var rnd = mulberry32(hashString(
          "zufall:" + s.orderIndex + ":" + s.size + ":" + s.ceiling + ":" + s.capacity));
        if (rnd() < 0.2) return null;
        var lo = s.cost + 1;
        if (lo > s.ceiling) return null;
        return clampBid(s, lo + Math.floor(rnd() * (s.ceiling - lo + 1)));
      } }
  ];
  /* Version variant used by the comparison screen: Taktik v2 keeps a
     capacity reserve for late high-ceiling orders. */
  var TAKTIK_V2 = { name: "Taktik", version: "v2",
    blurb: "Taktik with a late-game capacity reserve.",
    bid: function (s) {
      if (s.ordersLeft > 8 && s.capacity - s.size < 6) return null;
      return BOTS[2].bid(s);
    } };

  function roundRobin(bots, seed) {
    var table = {};
    bots.forEach(function (b) {
      table[b.name] = { name: b.name, wins: 0, draws: 0, losses: 0,
                        points: 0, scoreFor: 0, duels: 0 };
    });
    for (var i = 0; i < bots.length; i++) {
      for (var j = 0; j < bots.length; j++) {
        if (i === j) continue;
        var log = runDuel(bots[i], bots[j], seed + ":" + i + "v" + j);
        [[bots[i].name, log.totals[0], log.totals[1]],
         [bots[j].name, log.totals[1], log.totals[0]]].forEach(function (side) {
          var r = table[side[0]];
          r.duels++; r.scoreFor += side[1];
          if (side[1] > side[2]) { r.wins++; r.points += 3; }
          else if (side[1] === side[2]) { r.draws++; r.points += 1; }
          else r.losses++;
        });
      }
    }
    return Object.values(table).map(function (r) {
      r.avgScore = r.duels ? Math.round((r.scoreFor / r.duels) * 100) / 100 : 0;
      return r;
    }).sort(function (x, y) {
      return y.points - x.points || y.avgScore - x.avgScore;
    });
  }

  /* Same opponents, same seeds: where do X and Y diverge? */
  function compareVersions(botX, botY, opponents, seeds) {
    var rows = [], changed = [];
    opponents.forEach(function (opp) {
      seeds.forEach(function (seed) {
        var lx = runDuel(botX, opp, seed);
        var ly = runDuel(botY, opp, seed);
        rows.push({ opponent: opp.name, seed: String(seed),
          xScore: lx.totals[0], yScore: ly.totals[0],
          diff: ly.totals[0] - lx.totals[0] });
        for (var leg = 0; leg < 2; leg++) {
          for (var i = 0; i < ORDERS_PER_DUEL; i++) {
            var ex = lx.legs[leg].events[i], ey = ly.legs[leg].events[i];
            if (JSON.stringify(ex.bids) !== JSON.stringify(ey.bids) ||
                ex.winnerSeat !== ey.winnerSeat) {
              changed.push({ opponent: opp.name, seed: String(seed),
                leg: leg + 1, order: i, xBids: ex.bids, yBids: ey.bids,
                xWinnerSeat: ex.winnerSeat, yWinnerSeat: ey.winnerSeat });
            }
          }
        }
      });
    });
    return { rows: rows, changedOrders: changed };
  }

  root.BotArena = {
    ORDERS_PER_DUEL: ORDERS_PER_DUEL, START_CAPACITY: START_CAPACITY,
    COST_PER_UNIT: COST_PER_UNIT, makeOrders: makeOrders,
    bidValidity: bidValidity, runLeg: runLeg, runDuel: runDuel,
    roundRobin: roundRobin, compareVersions: compareVersions,
    BOTS: BOTS, TAKTIK_V2: TAKTIK_V2, hashString: hashString
  };
})(typeof window !== "undefined" ? window : globalThis);
