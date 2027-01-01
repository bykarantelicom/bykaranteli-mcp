import assert from "node:assert/strict";
import { test } from "node:test";

import { registerByKaranteliTools } from "../dist/tools.js";

/* get_liquidations since 1.1.16: the tool asks one route for the answer and never the dataset file. A route's answer
 * is served from memory: fetch is replaced for the length of one call and put back, so nothing here reaches a network. */
const BASE = "http://127.0.0.1:1";

function tools() {
  const map = new Map();
  registerByKaranteliTools({ registerTool: (name, def, handler) => map.set(name, { def, handler }) }, { baseUrl: BASE, publicUrl: "https://bykaranteli.com", version: "test" });
  return map;
}

async function call(args, answer, status = 200) {
  const { handler } = tools().get("get_liquidations");
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    asked.push(String(url).slice(BASE.length));
    return new Response(JSON.stringify(answer), { status, headers: { "content-type": "application/json" } });
  };
  try {
    const result = await handler(args);
    const text = result.content[0].text;
    return { asked, text, answer: result.isError === true ? null : JSON.parse(text), isError: result.isError === true };
  } finally {
    globalThis.fetch = real;
  }
}

const row = (date, symbol, exchange, long, short) => ({ date, symbol, exchange, long_liquidations_usd: long, short_liquidations_usd: short, events: 3, max_single_liquidation_usd: Math.max(long, short), source: "bykaranteli.com" });

/* The route's answer as the site sends it: every matching row counted in the totals, a list of the largest rows. */
function routeAnswer({ symbol = null, rows, matched }) {
  const long = 1_500_000;
  const short = 500_000;
  return {
    generatedAt: "2026-12-18T17:00:00.000Z",
    dataset: "liquidations-daily",
    recorded_since: "2026-07-30",
    note: "the route's own note",
    window_days: 2,
    dates_covered: ["2026-12-17", "2026-12-16"],
    symbol,
    totals: { long_liquidations_usd: long, short_liquidations_usd: short, total_liquidations_usd: long + short, events: 4321, rows_matched: matched },
    by_date: [
      { date: "2026-12-17", long_liquidations_usd: 1_000_000, short_liquidations_usd: 300_000, events: 3000, rows: matched - 5 },
      { date: "2026-12-16", long_liquidations_usd: 500_000, short_liquidations_usd: 200_000, events: 1321, rows: 5 },
    ],
    rows,
    rows_matched: matched,
    rows_returned: rows.length,
    limit: rows.length,
    truncated: matched > rows.length,
    links: { page: "https://bykaranteli.com/liquidations" },
  };
}

test("without arguments the tool asks for seven days and thirty rows, once, and never for the dataset file", async () => {
  const rows = Array.from({ length: 30 }, (_, i) => row("2026-12-17", `S${i}USDT`, "binance", 1000 - i, 10));
  const r = await call({}, routeAnswer({ rows, matched: 17_682 }));
  assert.deepEqual(r.asked, ["/api/public/liquidations/daily?days=7&limit=30"]);
  assert.equal(r.isError, false);
  assert.deepEqual(Object.keys(r.answer), ["summary", "rows", "rows_total", "rows_returned", "rows_matched", "truncated", "note", "source", "provenance", "trimmed"]);
  assert.deepEqual(r.answer.summary, {
    window_days: 7,
    dates_covered: ["2026-12-17", "2026-12-16"],
    totals: { long_liquidations_usd: 1_500_000, short_liquidations_usd: 500_000, total_liquidations_usd: 2_000_000, events: 4321, rows_matched: 17_682 },
    by_date: [
      { date: "2026-12-17", long_liquidations_usd: 1_000_000, short_liquidations_usd: 300_000, events: 3000, rows: 17_677 },
      { date: "2026-12-16", long_liquidations_usd: 500_000, short_liquidations_usd: 200_000, events: 1321, rows: 5 },
    ],
  });
  assert.deepEqual(r.answer.rows, rows);
  assert.equal(r.answer.rows_total, 17_682);
  assert.equal(r.answer.rows_matched, 17_682);
  assert.equal(r.answer.rows_returned, 30);
  assert.equal(r.answer.truncated, true);
  assert.match(r.answer.note, /^rows is capped at 30 of 17682 matching rows \(largest first\)\. Use summary\.totals and summary\.by_date for complete figures/);
  assert.deepEqual(r.answer.trimmed, [{ field: "rows", returned: 30, total: 17_682, more: "pass symbol, or limit up to 400" }]);
  assert.equal(r.answer.source, "https://bykaranteli.com/liquidations");
});

test("a symbol is asked for as the dataset writes it, a bare coin as its USDT contract, with 400 rows unless a limit is given", async () => {
  const rows = [row("2026-12-17", "BTCUSDT", "binance", 900, 100), row("2026-12-17", "BTCUSDT", "okx", 500, 50)];
  const btc = await call({ symbol: "BTC", days: 3 }, routeAnswer({ symbol: "BTCUSDT", rows, matched: 2 }));
  assert.deepEqual(btc.asked, ["/api/public/liquidations/daily?days=3&symbol=BTCUSDT&limit=400"]);
  assert.equal(btc.answer.summary.window_days, 3);
  assert.equal(btc.answer.truncated, false);
  assert.equal("trimmed" in btc.answer, false);
  assert.doesNotMatch(btc.answer.note, /capped/);
  assert.match(btc.answer.note, /^Recorded from the counted venues' public liquidation feeds/);
  const eth = await call({ symbol: "ETHUSDT", days: 90, limit: 5 }, routeAnswer({ symbol: "ETHUSDT", rows, matched: 2 }));
  assert.deepEqual(eth.asked, ["/api/public/liquidations/daily?days=90&symbol=ETHUSDT&limit=5"]);
  const all = await call({ limit: 400 }, routeAnswer({ rows, matched: 2 }));
  assert.deepEqual(all.asked, ["/api/public/liquidations/daily?days=7&limit=400"]);
});

test("the provenance names the route asked, the time the table was read, the first recorded day and the symbol's chart", async () => {
  const rows = [row("2026-12-17", "ETHUSDT", "binance", 900, 100)];
  const r = await call({ symbol: "ETH" }, routeAnswer({ symbol: "ETHUSDT", rows, matched: 1 }));
  const p = r.answer.provenance;
  assert.equal(p.api_path, "/api/public/liquidations/daily?days=7&symbol=ETHUSDT&limit=400");
  assert.equal(p.source_page, "https://bykaranteli.com/liquidations");
  assert.equal(p.generated_at, "2026-12-18T17:00:00.000Z");
  assert.equal(p.recorded_since, "2026-07-30");
  assert.equal(p.chart_url, "https://bykaranteli.com/chart?s=ETHUSDT&panes=liquidations,oi&heat=1&pr=1&rv=1");
  const any = await call({}, routeAnswer({ rows, matched: 1 }));
  assert.equal(any.answer.provenance.chart_url, "https://bykaranteli.com/chart?s=BTCUSDT&panes=liquidations,oi&heat=1&pr=1&rv=1");
});

test("a table without a row is zeros and an empty list; a body without the answer's fields and a refusal of the route are the tool's error", async () => {
  /* The route's answer for a table without a matching row: every field there, nothing in them. */
  const none = { ...routeAnswer({ rows: [], matched: 0 }), dates_covered: [], by_date: [], totals: { long_liquidations_usd: 0, short_liquidations_usd: 0, total_liquidations_usd: 0, events: 0, rows_matched: 0 } };
  const empty = await call({}, none);
  assert.equal(empty.isError, false);
  assert.deepEqual(empty.answer.summary.totals, { long_liquidations_usd: 0, short_liquidations_usd: 0, total_liquidations_usd: 0, events: 0, rows_matched: 0 });
  assert.deepEqual(empty.answer.summary.dates_covered, []);
  assert.deepEqual(empty.answer.rows, []);
  assert.equal(empty.answer.truncated, false);
  /* Zeros are an answer only when the route said them: a 200 that is not this answer must not read as "nothing was
   * liquidated" (code review of 18 Dec 2026). */
  const whole = routeAnswer({ rows: [row("2026-12-17", "BTCUSDT", "binance", 900, 100)], matched: 1 });
  const without = (key) => Object.fromEntries(Object.entries(whole).filter(([k]) => k !== key));
  const broken = [
    {},
    ["not", "an", "object"],
    "a text",
    null,
    { ok: true },
    without("totals"),
    without("rows"),
    without("rows_matched"),
    without("dates_covered"),
    without("by_date"),
    { ...whole, rows_matched: "1" },
    { ...whole, rows: { 0: whole.rows[0] } },
    { ...whole, totals: { ...whole.totals, total_liquidations_usd: undefined } },
    { ...whole, totals: { ...whole.totals, events: "4321" } },
    { ...whole, totals: [] },
  ];
  for (const body of broken) {
    const r = await call({}, body);
    assert.equal(r.isError, true, JSON.stringify(body).slice(0, 120));
    assert.match(r.text, /^Error fetching data from bykaranteli\.com: \/api\/public\/liquidations\/daily\?days=7&limit=30 answered without the fields of a daily liquidation answer\. Transient errors usually resolve on retry\.$/);
  }
  assert.equal((await call({}, whole)).isError, false, "the whole answer is taken");
  const gone = await call({}, { ok: false, error: "not_found" }, 404);
  assert.equal(gone.isError, true);
  assert.match(gone.text, /^Error fetching data from bykaranteli\.com: \/api\/public\/liquidations\/daily\?days=7&limit=30 returned HTTP 404: /);
  assert.match(gone.text, /permanent error/);
  const busy = await call({}, { ok: false, error: "liquidations_daily_unavailable" }, 503);
  assert.equal(busy.isError, true);
  assert.match(busy.text, /returned HTTP 503.*Transient errors usually resolve on retry\.$/);
});

test("the schema: the name, the three parameters and their bounds; a symbol's spelling is the handler's to read since 1.1.19", () => {
  const { def } = tools().get("get_liquidations");
  assert.deepEqual(Object.keys(def.inputSchema), ["symbol", "days", "limit"]);
  const ok = (key, v) => def.inputSchema[key].safeParse(v).success;
  assert.ok(ok("days", 1) && ok("days", 90) && !ok("days", 0) && !ok("days", 91) && !ok("days", 7.5));
  assert.ok(ok("limit", 1) && ok("limit", 400) && ok("limit", "30") && !ok("limit", 401) && !ok("limit", 0));
  assert.ok(ok("symbol", "btc") && ok("symbol", " ETHUSDT ") && ok("symbol", "H") && ok("symbol", "X".repeat(24)) && !ok("symbol", "X".repeat(25)) && !ok("symbol", " ") && !ok("symbol", ""));
  assert.equal(def.inputSchema.symbol.safeParse(" eth ").data, "eth", "trimmed; the handler writes the name (liquidation-symbols.test.mjs)");
});

test("the four descriptions of 1.1.16 say what the routes do", () => {
  const all = tools();
  const expiry = all.get("get_options_chain").def.inputSchema.expiry.description;
  assert.doesNotMatch(expiry, /\b\d{1,2}[A-Z]{3}\d{2}\b/, "no example date: an example of a past expiry was copied into calls and refused");
  assert.match(expiry, /taken from the expiries the answer lists/);
  assert.match(all.get("get_liquidation_leaderboard").def.inputSchema.days.description, /7, 14, 30, 60 or 90 \(default 30; any other value answers 30\)/);
  const etf = all.get("get_etf_flows").def.description;
  /* 1.1.19: the first rows are where each series begins, not where its recording began; the description says both. */
  assert.match(etf, /The series on file begins 2025-05-20 for BTC and ETH, 2025-10-28 for SOL and 2026-09-08 for XRP \(series_since\); this tool reads the free dataset, which serves the newest 366 days of it\. provenance\.recorded_since is the day ByKaranteli's own daily recording of the asset began, and rows older than it are a backfill\./);
  /* 1.1.21: the last sentence says what calendar_years is. */
  assert.match(etf, / calendar_years gives the net flow of each calendar year on file per asset, from the whole record and not only the 366 day window, with the year in progress and the year a series begins in flagged\.$/);
  assert.doesNotMatch(etf, /History by asset/);
  const tokenized = all.get("get_tokenized_stocks").def.description;
  assert.match(tokenized, /unit says of what \(token: one wrapper token; share: one share\), while premium_pct is per share either way/);
  assert.match(tokenized, /premium_pct is null, with the price kept, on a pair whose last price has stood still for an hour or more/);
});
