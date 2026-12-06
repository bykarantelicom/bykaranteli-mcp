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

test("no title, description or parameter text of any tool carries a long or a middle dash", () => {
  for (const [name, { def }] of tools()) {
    const texts = [def.title, def.description, ...Object.values(def.inputSchema ?? {}).map((p) => p?.description ?? "")];
    for (const t of texts) assert.ok(!/[\u2013\u2014]/.test(t ?? ""), `${name}: ${t}`);
  }
});
