import assert from "node:assert/strict";
import { test } from "node:test";

import { buildProvenance, chartUrlForApiPath } from "../dist/provenance.js";
import { registerByKaranteliTools } from "../dist/tools.js";

/* The provenance rules of 1.1.19: the chart link opens on the symbol asked for, the path is the request made, and the
 * time of an answer is the route's own under whichever name it gives it. A route's answer is served from memory: fetch
 * is replaced for the length of one call and put back, so nothing in this file reaches a network. */
const BASE = "http://127.0.0.1:1";

async function call(name, args, answer) {
  const map = new Map();
  registerByKaranteliTools({ registerTool: (n, def, handler) => map.set(n, handler) }, { baseUrl: BASE, publicUrl: "https://bykaranteli.com", version: "test" });
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    asked.push(String(url).slice(BASE.length));
    return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const result = await map.get(name)(args);
    assert.notEqual(result.isError, true, result.content[0].text);
    return { asked, answer: JSON.parse(result.content[0].text) };
  } finally {
    globalThis.fetch = real;
  }
}

const symbolOf = (p) => new URL(p.chart_url).searchParams.get("s");
const AT = { apiPath: "/api/public/coverage", sourcePage: "https://bykaranteli.com/coverage", fetchedAt: "2026-12-27T21:28:00.000Z" };

test("a funding tool filtered to one coin links that coin's chart, and api_path stays the request made", async () => {
  const arb = { generatedAt: "2026-12-27T21:22:11.099Z", note: "n", rows: ["BTCUSDT", "SOLUSDT"].map((symbol) => ({ symbol, netApr: 22.888, exchanges: [{ exchange: "binance", fundingRatePct: 0.005828 }] })) };
  const heat = { generatedAt: "2026-12-27T21:33:21.048Z", rows: ["BTCUSDT", "SOLUSDT"].map((symbol) => ({ symbol, fundingRatePct: 0.01 })) };
  for (const [name, route, body] of [["get_funding_arbitrage", "/api/public/funding-arb", arb], ["get_funding_heatmap", "/api/public/heatmap", heat]]) {
    for (const symbol of ["SOL", "sol/usdt"]) {
      const { answer, asked } = await call(name, { symbol }, body);
      assert.deepEqual(asked, [route]);
      assert.equal(symbolOf(answer.provenance), "SOLUSDT", name);
      assert.equal(answer.provenance.chart_image_url, answer.provenance.chart_url.replace("/chart?", "/api/og/chart?"));
      assert.equal(answer.provenance.api_path, route);
    }
    const all = await call(name, {}, body);
    assert.equal(symbolOf(all.answer.provenance), "BTCUSDT", name);
    assert.equal(all.answer.provenance.api_path, route);
  }
});

const etfRow = (date, asset) => ({ date, asset, net_inflow_usd: 4_107_644, net_assets_usd: 832_034_832, cumulative_inflow_usd: 1_388_744_784, value_traded_usd: 33_954_075, source: "bykaranteli.com" });
const etfFile = (meta) => ({ dataset: "etf-flows", meta, rows: ["2026-12-24", "2026-12-23", "2026-12-22"].flatMap((d) => [etfRow(d, "BTC"), etfRow(d, "SOL")]) });
const BACKFILL = / Rows dated before the day ByKaranteli's own daily recording of their asset began \(provenance\.recorded_since for one asset, recorded_since_by_asset for several\) are a backfill: they were filed from the source's history, not recorded day by day\.$/;

test("get_etf_flows names the file it read, the asset's chart, the file's own time and the first day of its window", async () => {
  const { answer, asked } = await call("get_etf_flows", { asset: "SOL" }, etfFile({ history_since: "2025-12-26", as_of: "2026-12-27T04:10:00.000Z", recorded_since: "2026-12-23" }));
  assert.deepEqual(asked, ["/api/v1/public/datasets/etf-flows.json"]);
  assert.equal(answer.provenance.api_path, "/api/v1/public/datasets/etf-flows.json");
  assert.equal(symbolOf(answer.provenance), "SOLUSDT");
  assert.equal(answer.generatedAt, "2026-12-27T04:10:00.000Z");
  assert.equal(answer.provenance.generated_at, "2026-12-27T04:10:00.000Z");
  assert.equal(answer.provenance.recorded_since, "2026-12-23");
  assert.equal(answer.window_since, "2025-12-26");
  assert.match(answer.note, BACKFILL);
  /* Only when a returned row is older than the recording: the newest two days are not. */
  const recent = await call("get_etf_flows", { asset: "SOL", days: 2 }, etfFile({ history_since: "2025-12-26", recorded_since: "2026-12-23" }));
  assert.deepEqual(recent.answer.rows.map((r) => r.date), ["2026-12-24", "2026-12-23"]);
  assert.doesNotMatch(recent.answer.note, /backfill/);
  /* A recording that began within a day does not make that day's own row a backfilled one. */
  const stamped = await call("get_etf_flows", { days: 2 }, etfFile({ recorded_since: "2026-12-23T06:00:00.000Z" }));
  assert.doesNotMatch(stamped.answer.note, /backfill/);
});

test("get_etf_flows states an asset's own two days: where its series begins and the day its recording began", async () => {
  /* The file as the site states it since 1.1.19: its own two days, and the two days of each asset (27 Dec 2026). */
  const meta = {
    history_since: "2025-12-26", as_of: "2026-12-27T09:06:38.289Z", recorded_since: "2026-07-30", series_since: "2025-05-20",
    recorded_since_by_asset: { BTC: "2026-07-30", ETH: "2026-07-30", SOL: "2026-09-01", XRP: "2026-10-05" },
    series_since_by_asset: { BTC: "2025-05-20", ETH: "2025-05-20", SOL: "2025-10-28", XRP: "2026-09-08" },
  };
  const file = { dataset: "etf-flows", meta, rows: ["2026-12-24", "2026-12-23"].flatMap((d) => ["BTC", "ETH", "SOL", "XRP"].map((a) => etfRow(d, a))) };
  /* XRP: its first row is later than the file's recorded day and is still not where its recording began. */
  const xrp = (await call("get_etf_flows", { asset: "XRP" }, file)).answer;
  assert.equal(xrp.provenance.recorded_since, "2026-10-05");
  assert.equal(xrp.series_since, "2026-09-08");
  assert.equal("recorded_since_by_asset" in xrp, false, "one asset: its day is in the provenance block");
  assert.doesNotMatch(xrp.note, /backfill/);
  const sol = (await call("get_etf_flows", { asset: "SOL" }, file)).answer;
  assert.equal(sol.provenance.recorded_since, "2026-09-01");
  assert.equal(sol.series_since, "2025-10-28");
  const btc = (await call("get_etf_flows", { asset: "BTC" }, file)).answer;
  assert.equal(btc.provenance.recorded_since, "2026-07-30");
  assert.equal(btc.series_since, "2025-05-20");
  /* Every asset at once: the file's day in the provenance block, and both maps. */
  const all = (await call("get_etf_flows", {}, file)).answer;
  assert.equal(all.provenance.recorded_since, "2026-07-30");
  assert.deepEqual(all.series_since, meta.series_since_by_asset);
  assert.deepEqual(all.recorded_since_by_asset, meta.recorded_since_by_asset);
  for (const a of [xrp, sol, btc, all]) assert.equal(a.provenance.generated_at, "2026-12-27T09:06:38.289Z");
  /* A row is a backfilled one when it is older than the day the recording of ITS asset began: SOL's row of 31 Aug 2026
   * and XRP's of 2 Oct 2026 are, though both are later than the file's own recorded day; BTC's of the same days is not. */
  const mixed = { ...file, rows: [...file.rows, etfRow("2026-10-02", "XRP"), etfRow("2026-10-02", "BTC"), etfRow("2026-08-31", "SOL"), etfRow("2026-08-31", "BTC")] };
  assert.match((await call("get_etf_flows", { asset: "XRP", days: 5 }, mixed)).answer.note, BACKFILL);
  assert.match((await call("get_etf_flows", { asset: "SOL", days: 5 }, mixed)).answer.note, BACKFILL);
  assert.doesNotMatch((await call("get_etf_flows", { asset: "BTC", days: 5 }, mixed)).answer.note, /backfill/);
  assert.match((await call("get_etf_flows", { days: 5 }, mixed)).answer.note, BACKFILL);
  assert.doesNotMatch((await call("get_etf_flows", { days: 2 }, mixed)).answer.note, /backfill/, "the newest two days are recorded ones for every asset");
  /* What is no day is not passed on, and an asset the file names no recording day for keeps the file's. */
  const odd = { ...file, meta: { ...meta, recorded_since_by_asset: { BTC: 20260730, XRP: "soon" }, series_since_by_asset: { BTC: 20250520, XRP: "soon", SOL: "2025-10-28T00:00:00Z" } } };
  const oddAll = (await call("get_etf_flows", {}, odd)).answer;
  assert.deepEqual(oddAll.series_since, { SOL: "2025-10-28" });
  assert.equal("recorded_since_by_asset" in oddAll, false);
  const oddXrp = (await call("get_etf_flows", { asset: "XRP" }, odd)).answer;
  assert.equal("series_since" in oddXrp, false);
  assert.equal(oddXrp.provenance.recorded_since, "2026-07-30");
  /* A file without the maps answers with the file's day, as a site from before them does. */
  const plain = (await call("get_etf_flows", { asset: "XRP" }, etfFile({ history_since: "2025-12-26", recorded_since: "2026-07-30" }))).answer;
  assert.equal("series_since" in plain, false);
  assert.equal(plain.provenance.recorded_since, "2026-07-30");
});

const YEARS_NOTE = " calendar_years is the net flow of each calendar year on file, from the whole record and not from the returned window: the sum of the finalized daily net flows of the year's US trading days (first_day to last_day). in_progress marks a year that can still gain a finalized day: its total then runs through last_day and is not final; from_series_start marks the year the asset's series begins in, which is counted from first_day.";

test("get_etf_flows passes on the calendar years the file states, and nothing when it states none", async () => {
  const KEYS = ["year", "first_day", "last_day", "sessions", "net_inflow_usd", "in_progress", "from_series_start"];
  const years = {
    BTC: [
      { year: 2025, first_day: "2025-05-20", last_day: "2025-12-31", sessions: 156, net_inflow_usd: 14170553928, in_progress: false, from_series_start: true },
      { year: 2026, first_day: "2026-01-02", last_day: "2026-12-30", sessions: 250, net_inflow_usd: -7347077834, in_progress: true, from_series_start: false },
    ],
    SOL: [{ year: 2026, first_day: "2026-01-02", last_day: "2026-12-30", sessions: 250, net_inflow_usd: 0, in_progress: true, from_series_start: false }],
    XRP: [{ year: 2026, first_day: "2026-09-08", last_day: "2026-12-30", sessions: 79, net_inflow_usd: 1250000, in_progress: true, from_series_start: true }],
  };
  const base = { history_since: "2025-12-26", as_of: "2026-12-31T04:10:00.000Z", recorded_since: "2026-12-23", recorded_since_by_asset: { BTC: "2026-12-23", SOL: "2026-12-23" } };
  const etf = async (args, meta) => (await call("get_etf_flows", args, etfFile(meta))).answer;
  const stated = { ...base, calendar_years_by_asset: years };

  /* One asset: its array. Every asset: the map, in the file's order. Directly before the window's own sum. */
  const btc = await etf({ asset: "BTC" }, stated);
  assert.deepEqual(btc.calendar_years, years.BTC);
  for (const y of btc.calendar_years) assert.deepEqual(Object.keys(y), KEYS);
  const all = await etf({}, stated);
  assert.deepEqual(all.calendar_years, years);
  assert.deepEqual(Object.keys(all.calendar_years), ["BTC", "SOL", "XRP"]);
  for (const answer of [btc, all]) {
    assert.ok(answer.note.endsWith(YEARS_NOTE));
    const keys = Object.keys(answer);
    assert.equal(keys.indexOf("calendar_years"), keys.indexOf("window_net_inflow_usd") - 1);
    assert.ok(keys.includes("calendar_years"));
  }
  assert.equal(Object.keys(all)[Object.keys(all).indexOf("calendar_years") - 1], "recorded_since_by_asset");

  /* A year that is not well formed is dropped, a day is its first 10 characters, and no other key is copied. */
  const good = years.BTC[1];
  const { first_day: _day, ...noFirstDay } = good;
  const bad = [{ ...good, year: "2026" }, noFirstDay, { ...good, in_progress: "yes" }, { ...good, net_inflow_usd: null }];
  const mixed = { ...base, calendar_years_by_asset: { BTC: [...bad, { ...good, first_day: "2026-01-02T00:00:00.000Z", extra: 1 }], SOL: bad } };
  const mixedAll = await etf({}, mixed);
  assert.deepEqual(mixedAll.calendar_years, { BTC: [good] });
  assert.deepEqual(Object.keys(mixedAll.calendar_years.BTC[0]), KEYS);
  assert.equal("calendar_years" in (await etf({ asset: "SOL" }, mixed)), false, "no well formed year of the asked asset");

  /* Nothing usable: no key and no word of it. */
  for (const [args, meta] of [
    [{}, { history_since: "2025-12-26" }],
    [{ asset: "BTC" }, { history_since: "2025-12-26" }],
    [{}, { ...base, calendar_years_by_asset: {} }],
    [{}, { ...base, calendar_years_by_asset: "x" }],
    [{ asset: "BTC" }, { ...base, calendar_years_by_asset: "x" }],
    [{ asset: "ETH" }, stated],
  ]) {
    const answer = await etf(args, meta);
    assert.equal("calendar_years" in answer, false);
    assert.doesNotMatch(answer.note, /calendar_years/);
  }

  /* And nothing else moved: without the key the answer is the same one, less calendar_years and its sentence. The
   * moment of the call is the one field that differs between two calls. */
  for (const args of [{}, { asset: "BTC" }, { asset: "BTC", days: 1 }]) {
    const { calendar_years: _years, ...rest } = await etf(args, stated);
    const without = await etf(args, base);
    const expected = { ...rest, note: rest.note.slice(0, -YEARS_NOTE.length), provenance: { ...rest.provenance, fetched_at: without.provenance.fetched_at } };
    assert.deepEqual(without, expected);
    assert.deepEqual(Object.keys(without), Object.keys(rest));
  }
});

test("get_etf_flows does not offer the moment of the call as the file's time", async () => {
  /* The file as the site sent it on 27 Dec 2026: the window's first day and no time. */
  const { answer } = await call("get_etf_flows", {}, etfFile({ history_since: "2025-12-26" }));
  assert.equal("generatedAt" in answer, false);
  assert.equal(answer.provenance.generated_at, null);
  assert.equal(answer.window_since, "2025-12-26");
  assert.doesNotMatch(answer.note, /backfill/);
  assert.equal(symbolOf(answer.provenance), "BTCUSDT");
  const bare = await call("get_etf_flows", {}, etfFile(undefined));
  assert.equal("window_since" in bare.answer, false);
  assert.equal("generatedAt" in bare.answer, false);
});

test("the time at the top of an answer is the route's own, under whichever name it gives it", async () => {
  const ladder = { ok: true, as_of: "2026-12-27T05:01:36.727Z", compare: [], changes: [], ladders: {} };
  const a = (await call("get_leverage_tiers", {}, ladder)).answer;
  assert.equal(a.generatedAt, "2026-12-27T05:01:36.727Z");
  assert.equal(a.provenance.generated_at, a.generatedAt);
  /* A route's own generatedAt wins over every other name. */
  const b = (await call("get_leverage_tiers", {}, { ...ladder, generatedAt: "2026-12-27T05:02:00.000Z" })).answer;
  assert.equal(b.generatedAt, "2026-12-27T05:02:00.000Z");
  assert.equal(b.provenance.generated_at, "2026-12-27T05:02:00.000Z");
  /* No stamp at all: no generatedAt, and the provenance block says the route gave none. The moment of the call is
   * never offered as the time of the data; it has its own field, fetched_at. */
  const before = Date.now();
  const c = (await call("get_leverage_tiers", {}, { ok: true, compare: [], changes: [], ladders: {} })).answer;
  assert.equal(c.provenance.generated_at, null);
  assert.equal("generatedAt" in c, false);
  assert.ok(Date.parse(c.provenance.fetched_at) >= before && Date.parse(c.provenance.fetched_at) <= Date.now());
  /* A generatedAt that is no string and no other stamp: the route's field is passed on as it came, nothing is made up. */
  const d = (await call("get_leverage_tiers", {}, { ok: true, generatedAt: 1_798_407_600_000, compare: [], changes: [], ladders: {} })).answer;
  assert.equal(d.generatedAt, 1_798_407_600_000);
  assert.equal(d.provenance.generated_at, null);
});

test("as_of_ms is read as a time after every named string, and only when it is one", async () => {
  const ms = 1_798_407_600_000;
  const iso = new Date(ms).toISOString();
  /* The route writes its integers as strings of digits: this is its own shape (read on 27 Dec 2026). */
  const { answer, asked } = await call("get_data_proof", {}, { network: "mainnet", as_of_ms: String(ms), epochs: [] });
  assert.deepEqual(asked, ["/api/v1/proof"]);
  assert.equal(answer.provenance.generated_at, iso);
  assert.equal(answer.generatedAt, iso);
  assert.equal(buildProvenance({ meta: { as_of_ms: ms } }, AT).generated_at, iso);
  assert.equal(buildProvenance({ as_of_ms: 0, meta: { as_of_ms: ms } }, AT).generated_at, iso);
  assert.equal(buildProvenance({ as_of_ms: ms, meta: { as_of: "2026-12-27T05:01:36.727Z" } }, AT).generated_at, "2026-12-27T05:01:36.727Z");
  /* The last one is finite and past what a date can hold: toISOString would throw and take the whole answer with it. */
  assert.equal(buildProvenance({ as_of_ms: ms }, AT).generated_at, iso, "a number is read as well");
  for (const bad of [0, -ms, "0", `-${ms}`, ` ${ms}`, `${ms}.5`, "1e12", "12ab", "", "9".repeat(17), String(9e15), Number.NaN, Number.POSITIVE_INFINITY, null, true, 9e15]) assert.equal(buildProvenance({ as_of_ms: bad }, AT).generated_at, null, String(bad));
});

test("a symbol the chart cannot name gives no chart link instead of another market's", () => {
  const route = "/api/public/liquidations/daily";
  for (const symbol of ["龙虾USDT", "B-MONEYUSDT", "B-MONEY-USDT", "xyz:NVDA", "BRK.B", "<x>", "BTC-USDT-SWAP"]) {
    assert.equal(chartUrlForApiPath(`${route}?symbol=${encodeURIComponent(symbol)}`), null, symbol);
    assert.equal(chartUrlForApiPath(route, symbol), null, symbol);
    const p = buildProvenance({}, { ...AT, apiPath: route, chartSymbol: symbol });
    assert.equal("chart_url" in p || "chart_image_url" in p, false, symbol);
  }
  /* What the chart can name reads as before. */
  const s = (path, symbol) => new URL(chartUrlForApiPath(path, symbol)).searchParams.get("s");
  assert.equal(s(route), "BTCUSDT");
  assert.equal(s(`${route}?symbol=eth`), "ETHUSDT");
  /* A separator inside one contract's name goes and the name stays: the dash in front of a trailing quote, a slash, an
   * underscore, a space. */
  for (const spelt of ["BTC-USDT", "btc-usdt", "BTC/USDT", "BTC_USDT", "btc usdt", " BTCUSDT "]) assert.equal(s(route, spelt), "BTCUSDT", spelt);
  assert.equal(s(route, "1000PEPE_USDT"), "1000PEPEUSDT");
  assert.equal(s(route, "BTC-USD"), "BTCUSD");
  assert.equal(s(route, "ETH-PERP"), "ETHPERP");
  assert.equal(s(`${route}?symbol=${encodeURIComponent("SOL-USDT")}`), "SOLUSDT");
  assert.equal(s(`${route}?symbol=`), "BTCUSDT", "an empty symbol is no symbol");
  assert.equal(s(`${route}?symbol=ETHUSDT`, "SOL"), "SOLUSDT", "the caller's symbol wins over the query's");
  assert.equal(chartUrlForApiPath("/api/public/coverage", "SOL"), null, "a route without a chart twin has none for any symbol");
});
