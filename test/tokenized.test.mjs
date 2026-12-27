import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod/v4";

import { registerByKaranteliTools } from "../dist/tools.js";

/* get_tokenized_stocks since 1.1.19: a default page under the smoke limit, and the premium view. The board below has
 * the fields and the size of the route's answer of 27 Dec 2026 (a wrapper about 465 characters, an exchange pair 179, a
 * row without its lists 414, the long note 10,131, eight Sundays of seven issuers), because a short example would prove
 * nothing about a size. A route's answer is served from memory: fetch is replaced for the length of one call and put
 * back, so nothing in this file reaches a network. */
const BASE = "http://127.0.0.1:1";
const DEFAULT_MAX_CHARS = 40_000;

function tool() {
  const map = new Map();
  registerByKaranteliTools({ registerTool: (name, def, handler) => map.set(name, { def, handler }) }, { baseUrl: BASE, publicUrl: "https://bykaranteli.com", version: "test" });
  return map.get("get_tokenized_stocks");
}

async function call(args, answer) {
  const { def, handler } = tool();
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    asked.push(String(url).slice(BASE.length));
    return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    /* Through the schema first, as a host passes them. */
    const result = await handler(z.object(def.inputSchema).parse(args));
    const text = result.content[0].text;
    return { asked, text, answer: JSON.parse(text), isError: result.isError === true };
  } finally {
    globalThis.fetch = real;
  }
}

/* The same call for an answer that is an error sentence and not JSON. */
async function callRaw(args, answer) {
  const { def, handler } = tool();
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
  try {
    const result = await handler(z.object(def.inputSchema).parse(args));
    return { text: result.content[0].text, isError: result.isError === true };
  } finally {
    globalThis.fetch = real;
  }
}

const cutOf = (answer, field) => (answer.trimmed ?? []).find((c) => c.field === field);
const LONG_NOTE = "Tokenized stocks: what every field of the board means. ".repeat(200).slice(0, 10_131);
const SHORT_NOTE = "Tokenized stocks: the short reading of the board. ".repeat(40).slice(0, 1_480);
const ISSUERS = ["ondo", "bstocks", "xstocks", "coinbase", "gstocks", "robinhood", "backpack"];
const SUNDAYS = ["2026-12-27", "2026-12-20", "2026-12-13", "2026-12-06", "2026-11-29", "2026-11-22", "2026-11-15", "2026-11-08"];

/* Every second wrapper has no address, as an exchange-only or circulating-supply row has none. */
const wrapper = (i) => ({
  chain: "ethereum", pools: 5, price: 142.19, issuer: "bstocks", status: "active", address: i % 2 ? null : `0x${String(i).padStart(40, "0")}`, holders: null,
  multiplier: 1.001901611752538, pools_seen: 9, supply_usd: 165_118_568.72, premium_pct: 0.151234, pool_fee_pct: 0.25, price_source: "reference",
  liquidity_usd: 1_814_883, supply_shares: 1_162_938.216843, supply_counted: true, volume_24h_usd: 176_178.64, wrapper_symbol: `W${i}`,
  price_per_share: 141.920123, pool_fee_known_share: 1, premium_beyond_fee_pct: 0,
});
const pair = (i) => ({ unit: "share", price: 141.9, venue: "binance", issuer: "bstocks", symbol: `W${i}B/USDT`, premium_pct: 0.0512, in_aggregate: true, volume_24h_usd: 2_706_750.22421, wrapper_symbol: `W${i}B` });
const row = (i, wrappers = 16, cex = 11) => ({
  cex: Array.from({ length: cex }, (_, k) => pair(k)),
  perp: { base: `S${i}`, oi_usd: 262_079_200.2852, venues: 20, liq_24h_usd: 90_452.49927550186, funding_rate_pct: 0, funding_interval_h: 8, funding_rate_8h_pct: 0 },
  wrappers: Array.from({ length: wrappers }, (_, k) => wrapper(k)),
  reference: { ts: "2026-12-27T21:00:00.000Z", fresh: true, price: 141.98395609, state: "closed", source: "binance_index" },
  supply_usd: 434_330_292.73 - i, underlying: `S${i}`, wrapper_basis_pct: null, cex_volume_24h_usd: 3_139_186.20518, dex_volume_24h_usd: 24_263_379.47,
});
const CHAINS = ["all", "bnb", "ton", "base", "morph", "plume", "solana", "algorand", "arbitrum", "ethereum", "hyperevm", "robinhood", "provenance"];
const DEXES = ["aero", "orca", "metric", "ramses", "meteora", "raydium", "uniswap", "aerodrome", "sushiswap", "communityV3", "pancakeswap"];
const by = (keys, value) => Object.fromEntries(keys.map((k) => [k, value]));
const TOTALS = {
  chains: 12, holders: 3_725_526, issuers: 12, wrappers: 4167, premium_n: 0, priced_by: { wrapper: 0, unpriced: 12, reference: 6142, issuer_oracle: 1 },
  supply_usd: 3_998_923_771.53, underlyings: 2282, unpriced_wrappers: 12, cex_volume_24h_usd: 45_835_733.33, dex_volume_24h_usd: 102_591_583.34,
  dex_volume_windows: { note: "Sums of daily closes of the trailing 24 h DEX volume of admitted pools. ".repeat(9), since: "2026-09-23", total: { d7: 1_484_655_195.41, d30: 8_372_943_693.46 }, by_chain: by(CHAINS.slice(1, 8), { d7: 101_626_308.25, d30: 682_208_375.72 }), by_venue: by(DEXES, { d1: 80_823_480.73, d7: 1_118_567_811.44 }), days_on_file: 30 },
  premium_median_pct: null, supply_usd_by_chain: by(CHAINS, 1_202_767_348.920001), supply_usd_by_issuer: by([...ISSUERS, "dinari", "figure", "reality", "securitize", "superstate"], 945_288_323.940002), dex_volume_24h_by_chain: by(CHAINS, 72_521_045.36999999),
  premium_beyond_fee_median_pct: null, supply_rows_counted: 6155, priced_by_unit: "supply rows with counted supply (one per wrapper and chain; xStocks once on chain all); wrappers counts tokens",
};
const sundays = () => SUNDAYS.flatMap((sunday) => ISSUERS.map((issuer) => ({ n: 150, issuer, sunday, p10_pct: -0.7615, p90_pct: 1.1285, median_pct: 0.1174 })));

/* The route's board. `short: false` is a site from before note_short. */
function board({ rows = 10, short = true, perRow } = {}) {
  return {
    ok: true, generated_at: "2026-12-27T21:20:35.000Z", as_of: "2026-12-27T21:20:00.000Z", note: LONG_NOTE, ...(short ? { note_short: SHORT_NOTE } : {}), totals: TOTALS,
    weekend: { threshold: 30, observations: 4598, left_out: 2, sundays: sundays() },
    rows_total: 2282, rows: Array.from({ length: rows }, (_, i) => row(i, ...(perRow ?? []))),
    links: { page: "https://bykaranteli.com/tokenized-stocks", daily: "https://bykaranteli.com/api/v1/public/datasets/tokenized-stocks-daily", history: "https://bykaranteli.com/api/x402/tokenized-stocks-history" },
  };
}

test("the test's board is the size of a real one", () => {
  const chars = (v) => JSON.stringify(v).length;
  const mean = (chars(wrapper(6)) + chars(wrapper(7))) / 2;
  assert.ok(Math.abs(mean - 465) <= 25, `a wrapper is ${mean} characters`);
  assert.ok(Math.abs(chars(pair(7)) - 179) <= 10, `a pair is ${chars(pair(7))} characters`);
  assert.ok(Math.abs(chars(row(1, 0, 0)) - 414) <= 40, `a row without its lists is ${chars(row(1, 0, 0))} characters`);
  assert.ok(Math.abs(chars(TOTALS) - 3_305) <= 300, `the totals are ${chars(TOTALS)} characters`);
  assert.ok(Math.abs(chars(board().weekend) - 5_951) <= 300, `the weekend block is ${chars(board().weekend)} characters`);
  assert.equal(LONG_NOTE.length, 10_131);
  assert.equal(SHORT_NOTE.length, 1_480);
});

test("the default page is under the smoke limit and names its four cuts", async (t) => {
  const route = board();
  const r = await call({}, route);
  t.diagnostic(`the default answer is ${r.text.length} characters`);
  assert.deepEqual(r.asked, ["/api/public/tokenized-stocks?top=10"]);
  assert.equal(r.isError, false);
  assert.ok(r.text.length < DEFAULT_MAX_CHARS, `${r.text.length} characters`);
  assert.equal(r.answer.note, SHORT_NOTE);
  assert.equal("note_short" in r.answer, false);
  assert.deepEqual(r.answer.weekend.sundays, route.weekend.sundays.filter((s) => s.sunday === "2026-12-27"));
  assert.equal(r.answer.weekend.observations, 4598, "the rest of the block is kept");
  assert.equal(r.answer.rows.length, 10);
  for (const [i, got] of r.answer.rows.entries()) {
    assert.deepEqual(got.wrappers, route.rows[i].wrappers.slice(0, 3));
    assert.deepEqual(got.cex, route.rows[i].cex.slice(0, 3));
  }
  assert.deepEqual(r.answer.totals, route.totals);
  assert.equal(r.answer.rows_total, 2282, "the route's own count");
  assert.equal(r.answer.rows_returned, 10);
  assert.deepEqual(r.answer.trimmed, [
    { field: "rows[].wrappers", returned: 30, total: 160, more: "pass underlying for every wrapper of one stock" },
    { field: "rows[].cex", returned: 30, total: 110, more: "pass underlying for every exchange pair of one stock" },
    { field: "note", returned: 1_480, total: 10_131, more: 'characters; detail "full" with underlying returns the route\'s whole note' },
    { field: "weekend.sundays", returned: 7, total: 56, more: 'detail "full" with underlying returns every Sunday on file' },
  ]);
  assert.equal(r.answer.generatedAt, "2026-12-27T21:20:35.000Z", "the board's own time, not the moment of the call");
});

test("the newest Sunday is read from the entries, whatever their order, and a board without the series passes through", async () => {
  const reversed = board();
  reversed.weekend.sundays.reverse();
  const r = await call({}, reversed);
  assert.equal(r.answer.weekend.sundays.length, 7);
  assert.ok(r.answer.weekend.sundays.every((s) => s.sunday === "2026-12-27"));
  for (const weekend of [null, { threshold: 30, observations: 0 }, { threshold: 30, sundays: [] }]) {
    const got = await call({}, { ...board(), weekend });
    assert.deepEqual(got.answer.weekend, weekend);
    assert.equal(cutOf(got.answer, "weekend.sundays"), undefined);
  }
});

test("detail compact asks for six stocks and keeps two wrappers and two pairs of each", async () => {
  const r = await call({ detail: "compact" }, board({ rows: 6 }));
  assert.deepEqual(r.asked, ["/api/public/tokenized-stocks?top=6"]);
  assert.ok(r.answer.rows.every((x) => x.wrappers.length === 2 && x.cex.length === 2));
  assert.equal(r.answer.note, SHORT_NOTE, "a note is never shortened by the compact rule");
  assert.equal("note_short" in r.answer, false);
  assert.deepEqual(r.answer.trimmed.slice(0, 4).map((c) => c.field), ["rows[].wrappers", "rows[].cex", "note", "weekend.sundays"]);
});

test("the largest board a caller can ask for by default detail is not the ceiling note", async () => {
  const r = await call({ top: 30 }, board({ rows: 30 }));
  assert.deepEqual(r.asked, ["/api/public/tokenized-stocks?top=30"]);
  assert.equal(r.answer.truncated, undefined, `${r.text.length} characters`);
  assert.equal(r.answer.rows.length, 30);
});

test("a route without note_short keeps its long note, and the note is not named as cut", async () => {
  const r = await call({}, board({ short: false }));
  assert.equal(r.answer.note, LONG_NOTE);
  assert.equal(cutOf(r.answer, "note"), undefined);
  assert.equal("note_short" in r.answer, false);
  /* A short note that is not shorter does not replace the note. */
  const same = await call({}, { ...board(), note: "Brief.", note_short: "Not so brief." });
  assert.equal(same.answer.note, "Brief.");
  assert.equal("note_short" in same.answer, false);
  assert.equal(cutOf(same.answer, "note"), undefined);
});

test("underlying keeps every wrapper and pair of the stock, with the short note and the newest Sunday; compact keeps the lists too", async () => {
  const route = board({ rows: 1, perRow: [24, 18] });
  const r = await call({ underlying: "tsla" }, route);
  assert.equal(new URL(BASE + r.asked[0]).searchParams.get("underlying"), "TSLA");
  assert.deepEqual(r.answer.rows, route.rows);
  assert.equal(r.answer.note, SHORT_NOTE);
  assert.deepEqual(r.answer.trimmed.map((c) => c.field), ["note", "weekend.sundays"]);
  const c = await call({ underlying: "TSLA", detail: "compact" }, route);
  assert.equal(c.answer.rows[0].wrappers.length, 24);
  assert.equal(c.answer.rows[0].cex.length, 18);
});

test("detail full is the route's answer: the long note, eight Sundays, nothing trimmed; five stocks unless told otherwise", async () => {
  const route = board({ rows: 1 });
  for (const detail of ["full", true]) {
    const r = await call({ underlying: "TSLA", detail }, route);
    assert.equal(r.answer.note, LONG_NOTE);
    assert.equal(r.answer.note_short, SHORT_NOTE);
    assert.deepEqual(r.answer.weekend, route.weekend);
    assert.deepEqual(r.answer.rows, route.rows);
    assert.equal("trimmed" in r.answer, false);
  }
  const whole = await call({ detail: "full" }, board({ rows: 5 }));
  assert.deepEqual(whole.asked, ["/api/public/tokenized-stocks?top=5"]);
  assert.equal(whole.answer.truncated, undefined, `${whole.text.length} characters`);
  assert.equal(whole.answer.rows[0].wrappers.length, 16);
  assert.deepEqual((await call({ detail: "full", top: 2 }, board({ rows: 2 }))).asked, ["/api/public/tokenized-stocks?top=2"]);
});

const ranked = (i, sign) => ({ underlying: `S${i}`, issuer: "xstocks", wrapper_symbol: `S${i}x`, chain: "solana", premium_pct: sign * (3.123456 - i / 10), pool_fee_pct: 0.3, premium_beyond_fee_pct: sign * (2.823456 - i / 10), price_per_share: 251.2, reference_state: "market", liquidity_usd: 1_234_567, volume_24h_usd: 345_678 });
function premiumAnswer(n, { above = n, below = n } = {}) {
  return {
    ok: true, view: "premium", generated_at: "2026-12-28T15:10:35.000Z", as_of: "2026-12-28T15:10:00.000Z", premium_state: "open", premium_reason: null, ranked_by: "premium_beyond_fee_pct",
    counts: { with_premium: 300, above, below, inside_fee: 120 },
    above: Array.from({ length: Math.min(n, above) }, (_, i) => ranked(i, 1)), below: Array.from({ length: Math.min(n, below) }, (_, i) => ranked(i, -1)),
    note: "The wrappers furthest from the real share, by the part of the premium beyond the pool's own fee.", links: { page: "https://bykaranteli.com/tokenized-stocks", board: "https://bykaranteli.com/api/public/tokenized-stocks" },
  };
}

test("view premium asks the route for the ranking, with its rows per list and the board's filters", async () => {
  assert.deepEqual((await call({ view: "premium" }, premiumAnswer(10))).asked, ["/api/public/tokenized-stocks?view=premium&top=10"]);
  assert.deepEqual((await call({ view: "premium", top: 7 }, premiumAnswer(7))).asked, ["/api/public/tokenized-stocks?view=premium&top=7"]);
  assert.deepEqual((await call({ view: "premium", detail: "compact" }, premiumAnswer(5))).asked, ["/api/public/tokenized-stocks?view=premium&top=5"]);
  assert.deepEqual((await call({ view: "premium", top: 7, detail: "compact" }, premiumAnswer(7))).asked, ["/api/public/tokenized-stocks?view=premium&top=7"]);
  assert.deepEqual((await call({ view: "premium", underlying: "tsla", issuer: "ondo", chain: "bnb" }, premiumAnswer(1))).asked, ["/api/public/tokenized-stocks?view=premium&top=10&underlying=TSLA&issuer=ondo&chain=bnb"]);
  assert.deepEqual((await call({ view: "board" }, board())).asked, ["/api/public/tokenized-stocks?top=10"]);
});

test("view premium passes the two lists on and names a list the route cut", async () => {
  const route = premiumAnswer(10, { above: 41, below: 23 });
  const r = await call({ view: "premium" }, route);
  assert.deepEqual(r.answer.above, route.above);
  assert.deepEqual(r.answer.below, route.below);
  assert.deepEqual(r.answer.counts, route.counts);
  assert.deepEqual(r.answer.trimmed, [
    { field: "above", returned: 10, total: 41, more: "top up to 30" },
    { field: "below", returned: 10, total: 23, more: "top up to 30" },
  ]);
  assert.equal(r.answer.generatedAt, "2026-12-28T15:10:35.000Z");
  assert.equal(r.answer.provenance.source_page, "https://bykaranteli.com/tokenized-stocks");
  assert.equal("rows_returned" in r.answer, false);
  const oneSide = await call({ view: "premium" }, premiumAnswer(10, { above: 41, below: 4 }));
  assert.deepEqual(oneSide.answer.trimmed.map((c) => c.field), ["above"]);
  assert.equal("trimmed" in (await call({ view: "premium" }, premiumAnswer(3))).answer, false);
  const c = await call({ view: "premium", detail: "compact" }, premiumAnswer(5, { above: 41, below: 23 }));
  assert.equal(c.answer.above.length, 5);
  assert.equal(c.answer.above[0].premium_beyond_fee_pct, 2.8235, "compact rounds");
  assert.deepEqual(c.answer.trimmed.map((x) => [x.field, x.returned, x.total]), [["above", 5, 41], ["below", 5, 23]]);
});

test("view premium against a site that does not know the view is an error, not a board under another name", async () => {
  /* The route before the view ignored the parameter and sent the board. */
  for (const answer of [board(), { ...premiumAnswer(3), view: "board" }, { ...premiumAnswer(3), above: undefined }, { ok: true }, []]) {
    const r = await callRaw({ view: "premium" }, answer);
    assert.equal(r.isError, true);
    assert.match(r.text, /^Error fetching data from bykaranteli\.com: \/api\/public\/tokenized-stocks\?view=premium&top=10 answered without the fields of the premium view\./);
  }
});

test("view premium while the stock market is closed: two empty lists and the state, nothing trimmed", async () => {
  const route = { ...premiumAnswer(0), premium_state: "closed", premium_reason: "market_closed", counts: { with_premium: 0, above: 0, below: 0, inside_fee: 0 } };
  const { answer, isError } = await call({ view: "premium" }, route);
  assert.equal(isError, false);
  for (const key of Object.keys(route)) assert.deepEqual(answer[key], route[key], key);
  assert.equal("trimmed" in answer, false);
});

test("the schema takes top from 1 to 30 and the two views; the description says what each answers and gives no reason for a gap", () => {
  const { def } = tool();
  const schema = z.object(def.inputSchema);
  for (const good of [{}, { top: 1 }, { top: 30 }, { view: "board" }, { view: "premium", top: 30 }]) assert.ok(schema.safeParse(good).success, JSON.stringify(good));
  for (const bad of [{ top: 31 }, { top: 200 }, { top: 0 }, { top: 2.5 }, { view: "discount" }]) assert.equal(schema.safeParse(bad).success, false, JSON.stringify(bad));
  const texts = [def.title, def.description, ...Object.values(def.inputSchema).map((p) => p.description ?? "")].join(" ");
  assert.doesNotMatch(texts, /discount|arbitrage/i);
  assert.match(def.description, /top \(up to 30\)/);
  assert.match(def.description, /exchange pairs are not in this ranking/);
  assert.match(def.description, /premium_state is "closed"/);
});
