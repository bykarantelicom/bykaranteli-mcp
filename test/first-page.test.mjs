import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod/v4";

import { registerByKaranteliTools } from "../dist/tools.js";

/* The first pages of 1.1.14, read through the handlers a host registers. A route's answer is served from memory:
 * fetch is replaced for the length of one call and put back, so nothing in this file reaches a network. */
const BASE = "http://127.0.0.1:1";

function tools() {
  const map = new Map();
  registerByKaranteliTools({ registerTool: (name, def, handler) => map.set(name, { def, handler }) }, { baseUrl: BASE, publicUrl: "https://bykaranteli.com", version: "test" });
  return map;
}

async function call(name, args, routes) {
  const { handler } = tools().get(name);
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    const path = String(url).slice(BASE.length);
    asked.push(path);
    if (!(path in routes)) return new Response(JSON.stringify({ error: "not_served", path }), { status: 404 });
    return new Response(JSON.stringify(routes[path]), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const result = await handler(args);
    const text = result.content[0].text;
    return { asked, text, answer: JSON.parse(text), isError: result.isError === true };
  } finally {
    globalThis.fetch = real;
  }
}

const cutOf = (answer, field) => (answer.trimmed ?? []).find((c) => c.field === field);

/* One spent output with the fields and the size the route sends (732 characters an event on 6 Dec 2026): the
 * outpoint, the spending transaction and the alert sentence that repeats both. */
function event(i) {
  const outpoint = `${String(i).padStart(4, "0")}${"a".repeat(60)}:0`;
  const spending_txid = `${String(i).padStart(4, "0")}${"b".repeat(60)}`;
  const spent_at_height = 978_834 + i;
  return {
    sats: 5_000_000_000,
    outpoint,
    alert_text: `An output whose public key has been exposed on-chain since 2010 moved: ${outpoint} was spent in transaction ${spending_txid} at block ${spent_at_height}, Bitcoin mainnet. A spend by the rightful key holder is indistinguishable from any other valid spend; this is a data point against the published baseline movement rate, not evidence of a quantum attack.`,
    spending_txid,
    spent_at_height,
    watched_since_height: 33_548,
    exposed_since_year_approx: 2010,
  };
}

/* The route's answer with that many spent outputs in the newest snapshot and a daily series of the given length
 * (116 points on 6 Dec 2026, one more every day; a point is 110 characters). */
function quantumAnswer(events, seriesDays = 116) {
  return {
    generatedAt: "2026-12-06T05:47:00.000Z",
    latest: { date: "2026-12-06", exposed_btc: 1_904_405.5020007, movement_events: Array.from({ length: events }, (_, i) => event(i)) },
    series: Array.from({ length: seriesDays }, (_, i) => ({ dateKey: `2026-08-${String(13 + (i % 18)).padStart(2, "0")}`, baseHeight: 962_212 + i * 144, exposedBtc: 1_936_281.09637051 - i, exposedPctValue: 9.64803028714012 })),
    movement_days: Array.from({ length: 7 }, (_, i) => ({ date: `2026-12-0${7 - i}`, base_height: 978_958 - i * 130, outputs: 30 + i, btc: 1500 + i * 50, first_spent_height: 978_834, last_spent_height: 978_958 })),
    movement_since_recording: { since: "2026-08-13", outputs: 247, btc: 12350.02, last_7d: { outputs: 231, btc: 11550 } },
  };
}

test("the test's event is the size of a real one", () => {
  assert.equal(JSON.stringify(event(7)).length + 1, 732, "with the comma that follows it in the list");
  const point = JSON.stringify(quantumAnswer(0).series[0]).length;
  assert.ok(point >= 105 && point <= 115, `a series point is ${point} characters`);
});

test("get_quantum_exposure answers the first 10 spent outputs in the route's order and names the cut; the days, the totals and the series are whole", async () => {
  const route = quantumAnswer(120);
  assert.ok(JSON.stringify(route).length > 100_000, "the whole route answer is over the ceiling, as 115 real events were going to be");
  const { answer, text, asked } = await call("get_quantum_exposure", {}, { "/api/public/quantum": route });
  assert.deepEqual(asked, ["/api/public/quantum"]);
  assert.ok(text.length < 25_000, `the first page is ${text.length} characters`);
  assert.equal(answer.truncated, undefined, "not the ceiling note");
  assert.deepEqual(answer.latest.movement_events, route.latest.movement_events.slice(0, 10));
  assert.equal(answer.latest.exposed_btc, 1_904_405.5020007);
  assert.deepEqual(answer.movement_days, route.movement_days);
  assert.deepEqual(answer.movement_since_recording, route.movement_since_recording);
  assert.deepEqual(answer.series, route.series);
  assert.deepEqual(cutOf(answer, "latest.movement_events"), { field: "latest.movement_events", returned: 10, total: 120, more: "pass limit up to 50; movement_days counts every spent output of a day" });
});

test("get_quantum_exposure with limit returns that many, and an answer that needs no cut carries no trimmed entry", async () => {
  const more = await call("get_quantum_exposure", { limit: 50 }, { "/api/public/quantum": quantumAnswer(120) });
  assert.equal(more.answer.latest.movement_events.length, 50);
  assert.equal(cutOf(more.answer, "latest.movement_events").returned, 50);
  assert.ok(more.text.length <= 55_000, `50 events are ${more.text.length} characters`);
  /* The largest page still answers when the daily series is a year longer than on 6 Dec 2026. */
  const later = await call("get_quantum_exposure", { limit: 50 }, { "/api/public/quantum": quantumAnswer(400, 116 + 366) });
  assert.equal(later.answer.truncated, undefined, `${later.text.length} characters`);
  assert.equal(later.answer.latest.movement_events.length, 50);
  assert.ok(later.text.length <= 100_000, `50 events and a series of 482 days are ${later.text.length} characters`);
  const whole = await call("get_quantum_exposure", { limit: 50 }, { "/api/public/quantum": quantumAnswer(49) });
  assert.equal(whole.answer.latest.movement_events.length, 49);
  assert.equal(whole.answer.trimmed, undefined);
  const quiet = await call("get_quantum_exposure", {}, { "/api/public/quantum": quantumAnswer(0) });
  assert.deepEqual(quiet.answer.latest.movement_events, []);
  assert.equal(quiet.answer.trimmed, undefined);
  /* A route answer without the block (an older web release) passes through. */
  const old = await call("get_quantum_exposure", {}, { "/api/public/quantum": { generatedAt: "2026-12-06T05:47:00.000Z", series: [] } });
  assert.equal(old.answer.latest, undefined);
  assert.equal(old.isError, false);
});

test("get_quantum_exposure takes limit from 1 to 50 and nothing else", () => {
  const schema = z.object(tools().get("get_quantum_exposure").def.inputSchema);
  assert.deepEqual(schema.parse({}), {});
  assert.deepEqual(schema.parse({ limit: "25" }), { limit: 25 });
  assert.deepEqual(schema.parse({ limit: 50 }), { limit: 50 });
  for (const bad of [0, 51, 100, 2.5, "many"]) assert.equal(schema.safeParse({ limit: bad }).success, false, `limit ${bad}`);
});

/* The leverage change log as the route sends it: newest first. */
const change = (i, kind) => ({ ts: `2026-12-06T05:${String(59 - (i % 60)).padStart(2, "0")}:00.000Z`, id: i, kind, venue: "v", symbol: `S${i}` });
const log = (kinds) => kinds.map((kind, i) => change(i, kind));
const MOVE = "max_leverage_change";
const EDIT = "tier_change";
const leverageAnswer = (changes) => ({ generatedAt: "2026-12-06T05:10:00.000Z", rows: [], compare: [], changes, changes_7d: 399, changes_7d_size_only: 322, ladders: {} });

test("get_leverage_tiers keeps up to half of a shortened change log for moves of max leverage, in the route's order", async () => {
  /* 6 Dec 2026: the first 30 rows of the route's 60 were one morning's size edits, the 30 moves sat behind them. */
  const changes = log([...Array(30).fill(EDIT), ...Array(30).fill(MOVE)]);
  const { answer } = await call("get_leverage_tiers", {}, { "/api/public/leverage-tiers": leverageAnswer(changes) });
  assert.equal(answer.changes.length, 30);
  assert.deepEqual(answer.changes.map((r) => r.id), [...changes.slice(0, 15), ...changes.slice(30, 45)].map((r) => r.id), "the newest 15 edits, then the newest 15 moves");
  assert.equal(answer.changes.filter((r) => r.kind === MOVE).length, 15);
  assert.deepEqual(cutOf(answer, "changes"), { field: "changes", returned: 30, total: 60, more: "pass limit up to 300; up to half of a shortened list are moves of max leverage" });
  assert.equal(answer.changes_7d, 399);
  assert.equal(answer.changes_7d_size_only, 322);
});

test("get_leverage_tiers: a kind with fewer rows than its half leaves the room to the other, and rows of both kinds stay interleaved as the route sent them", async () => {
  const few = log([EDIT, MOVE, ...Array(40).fill(EDIT), MOVE, MOVE, ...Array(16).fill(EDIT)]);
  const a = (await call("get_leverage_tiers", {}, { "/api/public/leverage-tiers": leverageAnswer(few) })).answer;
  assert.equal(a.changes.length, 30);
  assert.deepEqual(a.changes.filter((r) => r.kind === MOVE).map((r) => r.id), [1, 42, 43], "every move of the list is on the page");
  assert.deepEqual(a.changes.map((r) => r.id), [...few.filter((r) => r.kind === EDIT).slice(0, 27).map((r) => r.id), 1, 42, 43].sort((x, y) => x - y), "27 newest edits and the three moves, in the route's order");
  assert.equal(a.changes[1].id, 1, "a move between two edits keeps its place");

  const noMoves = log(Array(60).fill(EDIT));
  const b = (await call("get_leverage_tiers", {}, { "/api/public/leverage-tiers": leverageAnswer(noMoves) })).answer;
  assert.deepEqual(b.changes.map((r) => r.id), noMoves.slice(0, 30).map((r) => r.id));

  const fewEdits = log([...Array(4).fill(EDIT), ...Array(56).fill(MOVE)]);
  const c = (await call("get_leverage_tiers", {}, { "/api/public/leverage-tiers": leverageAnswer(fewEdits) })).answer;
  assert.equal(c.changes.filter((r) => r.kind === EDIT).length, 4);
  assert.equal(c.changes.filter((r) => r.kind === MOVE).length, 26);

  const odd = (await call("get_leverage_tiers", { limit: 5 }, { "/api/public/leverage-tiers": leverageAnswer(log([...Array(30).fill(EDIT), ...Array(30).fill(MOVE)])) })).answer;
  assert.equal(odd.changes.filter((r) => r.kind === MOVE).length, 2, "half of an odd limit is rounded down for the moves");
  assert.equal(odd.changes.length, 5);
});

test("get_leverage_tiers: a list no longer than the page, a larger limit and a call with symbol are not cut", async () => {
  const changes = log([...Array(30).fill(EDIT), ...Array(30).fill(MOVE)]);
  const short = log([EDIT, MOVE, EDIT]);
  const a = (await call("get_leverage_tiers", {}, { "/api/public/leverage-tiers": leverageAnswer(short) })).answer;
  assert.deepEqual(a.changes, short);
  assert.equal(cutOf(a, "changes"), undefined);
  const b = (await call("get_leverage_tiers", { limit: 300 }, { "/api/public/leverage-tiers": leverageAnswer(changes) })).answer;
  assert.deepEqual(b.changes, changes);
  assert.equal(cutOf(b, "changes"), undefined);
  const c = await call("get_leverage_tiers", { symbol: "sol" }, { "/api/public/leverage-tiers?symbol=SOL": leverageAnswer(changes) });
  assert.deepEqual(c.asked, ["/api/public/leverage-tiers?symbol=SOL"]);
  assert.deepEqual(c.answer.changes, changes);
  assert.equal(c.answer.trimmed, undefined);
  /* An answer without the list (one venue's flat rows) passes through. */
  const d = (await call("get_leverage_tiers", { venue: "Bybit" }, { "/api/public/leverage-tiers?venue=bybit": { generatedAt: "2026-12-06T05:10:00.000Z", rows: Array.from({ length: 40 }, (_, i) => ({ i })) } })).answer;
  assert.equal(d.changes, undefined);
  assert.equal(d.rows.length, 30);
});

test("get_tradfi_board takes every market its description names, FX and a lower-case one included", () => {
  const { def } = tools().get("get_tradfi_board");
  const schema = z.object(def.inputSchema);
  const named = def.description.match(/Filter by market \(([^)]+)\)/)[1].split(", ");
  assert.ok(named.includes("FX") && named.includes("TW_EQUITY"), named.join(" "));
  for (const market of named) {
    assert.equal(schema.parse({ market }).market, market);
    assert.equal(schema.parse({ market: market.toLowerCase() }).market, market);
    assert.ok(def.inputSchema.market.description.split(" | ").some((part) => part.replace(/^.*: /, "") === market), `${market} is in the parameter's own list`);
  }
});

/* 1.1.17: venue coinbase_us reads the US exchange's board from /api/public/us-perps. Without a symbol the route's
 * tradfi=1 rows (the exchange's stock and index contracts), cut to the first page; with one, that contract by the
 * exchange's own code; market belongs to the Binance board and is refused before a route is asked. Arguments pass
 * through the tool's schema first, as a host passes them. */
test("get_tradfi_board venue coinbase_us: the US board's stock and index rows, one contract by its code, market refused", async () => {
  const { def, handler } = tools().get("get_tradfi_board");
  const schema = z.object(def.inputSchema);
  assert.deepEqual(Object.keys(def.inputSchema), ["market", "symbol", "venue", "limit"]);
  assert.equal(schema.parse({ venue: "coinbase_us" }).venue, "coinbase_us");
  assert.equal(schema.parse({ venue: "binance" }).venue, "binance");
  assert.equal(schema.safeParse({ venue: "okx" }).success, false);
  assert.equal(schema.parse({}).venue, undefined);
  assert.ok(def.description.includes("Pass venue coinbase_us for the stock and index perpetual futures of Coinbase Derivatives"), def.description);
  assert.ok(def.description.includes("is not a live figure"), "the open interest is an end of day count and the description says so");
  assert.ok(def.description.endsWith("Without symbol, the first 30 contracts by open interest; pass symbol, or limit (up to 150) for more."));

  const row = (i) => ({ code: `C${String(i).padStart(2, "0")}`, class: i % 10 === 0 ? "indices" : "stocks", tradfi: true, oi_usd: 1_000_000 - i });
  const board = { generatedAt: "2026-12-20T11:20:00.000Z", venue: "coinbase_derivatives", as_of: "2026-12-20T11:20:00.000Z", stale: false, recorded_since: "2026-12-17", instruments: 87, count: 63, rows: Array.from({ length: 63 }, (_, i) => row(i)) };
  const first = await call("get_tradfi_board", schema.parse({ venue: "coinbase_us" }), { "/api/public/us-perps?tradfi=1": board });
  assert.deepEqual(first.asked, ["/api/public/us-perps?tradfi=1"]);
  assert.equal(first.isError, false);
  assert.equal(first.answer.rows.length, 30);
  assert.deepEqual(first.answer.rows[0], row(0));
  assert.equal(first.answer.rows_total, 63);
  assert.equal(first.answer.rows_returned, 30);
  assert.deepEqual(cutOf(first.answer, "rows"), { field: "rows", returned: 30, total: 63, more: "pass symbol, or limit up to 150" });
  assert.equal(first.answer.provenance.source_page, "https://bykaranteli.com/tradfi");
  assert.equal(first.answer.provenance.api_path, "/api/public/us-perps?tradfi=1");
  assert.equal(first.answer.provenance.recorded_since, "2026-12-17");

  const all = await call("get_tradfi_board", schema.parse({ venue: "coinbase_us", limit: 150 }), { "/api/public/us-perps?tradfi=1": board });
  assert.equal(all.answer.rows.length, 63);
  assert.equal(all.answer.trimmed, undefined);

  /* A symbol is a ticker, and the route resolves it among the stock and index contracts alone (tradfi=1 rides with
   * it): the exchange's code PEP is its PEPE contract, and a tool of stock and index futures must not answer with
   * it. The handler passes the ticker as the schema read it and shortens nothing itself. */
  const one = { ...board, count: 1, rows: [{ code: "PEPSI", underlying: "PEP", class: "stocks", tradfi: true }] };
  for (const [symbol, sent] of [["pep", "PEP"], ["AAPLUSDT", "AAPLUSDT"], ["V", "V"], ["brk.b", "BRK.B"]]) {
    const path = `/api/public/us-perps?tradfi=1&symbol=${sent}`;
    const got = await call("get_tradfi_board", schema.parse({ venue: "coinbase_us", symbol }), { [path]: one });
    assert.deepEqual(got.asked, [path], symbol);
    assert.deepEqual(got.answer.rows, one.rows, symbol);
    assert.equal(got.answer.trimmed, undefined);
  }
  assert.ok(def.description.includes("looked up among the stock and index contracts"), def.description);
  /* The pattern takes a ticker of one character and one with a dot, and still refuses what is not a symbol. */
  assert.equal(schema.safeParse({ symbol: "V" }).success, true);
  assert.equal(schema.safeParse({ symbol: "BRK.B" }).success, true);
  assert.equal(schema.safeParse({ symbol: "not a symbol!!" }).success, false);
  assert.equal(schema.safeParse({ symbol: "" }).success, false);

  const real = globalThis.fetch;
  let asked = 0;
  globalThis.fetch = async () => { asked += 1; return new Response("{}", { status: 200 }); };
  try {
    const refused = await handler(schema.parse({ venue: "coinbase_us", market: "equity" }));
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /^Invalid input: market filters the Binance board; with venue coinbase_us pass symbol/);
    assert.equal(asked, 0, "nothing is asked for a call that is refused");
  } finally {
    globalThis.fetch = real;
  }

  /* Without the venue, and with venue binance, the tool asks the Binance board as before. */
  const binance = { generatedAt: "2026-12-20T11:20:00.000Z", rows: [{ symbol: "TSLAUSDT", market: "EQUITY" }], by_market: [] };
  for (const args of [{}, { venue: "binance" }]) {
    const got = await call("get_tradfi_board", schema.parse(args), { "/api/public/tradfi": binance });
    assert.deepEqual(got.asked, ["/api/public/tradfi"]);
    assert.equal(got.answer.provenance.source_page, "https://bykaranteli.com/tradfi");
  }
});

/* 1.1.17 (the site's pending 2.8 (ep)): a metric whose reading changed is one series from that day on, and the tool
 * says so before a model calls it for a series that is being counted again. */
test("get_metric_context says a series whose reading changed is counted again from that day", () => {
  const { def } = tools().get("get_metric_context");
  assert.ok(def.description.includes("A series whose reading changed is counted again from that day: until it holds 60 counted days the answer is INSUFFICIENT_HISTORY with series_since, the day the count began."), def.description);
});

test("no title, description or parameter text of any tool carries a long or a middle dash", () => {
  for (const [name, { def }] of tools()) {
    const texts = [def.title, def.description, ...Object.values(def.inputSchema ?? {}).map((p) => p?.description ?? "")];
    for (const t of texts) assert.ok(!/[\u2013\u2014]/.test(t ?? ""), `${name}: ${t}`);
  }
});
