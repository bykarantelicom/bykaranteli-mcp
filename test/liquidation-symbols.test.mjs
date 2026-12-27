import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod/v4";

import { registerByKaranteliTools } from "../dist/tools.js";

/* The symbols get_liquidations takes since 1.1.19: the venues' contract names, a dash and Han characters included, and
 * the spellings a model writes. A route's answer is served from memory: fetch is replaced for the length of one call and
 * put back, so nothing in this file reaches a network. */
const BASE = "http://127.0.0.1:1";

function tool() {
  const map = new Map();
  registerByKaranteliTools({ registerTool: (name, def, handler) => map.set(name, { def, handler }) }, { baseUrl: BASE, publicUrl: "https://bykaranteli.com", version: "test" });
  return map.get("get_liquidations");
}

function routeAnswer(matched) {
  const usd = matched ? 1000 : 0;
  return {
    generatedAt: "2026-12-27T21:28:54.776Z",
    recorded_since: "2026-07-30",
    dates_covered: matched ? ["2026-12-26"] : [],
    totals: { long_liquidations_usd: usd, short_liquidations_usd: 0, total_liquidations_usd: usd, events: matched, rows_matched: matched },
    by_date: [],
    rows: Array.from({ length: matched }, () => ({ date: "2026-12-26", exchange: "binance", long_liquidations_usd: usd, short_liquidations_usd: 0 })),
    rows_matched: matched,
  };
}

async function call(args, matched = 1) {
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    asked.push(new URL(String(url)));
    return new Response(JSON.stringify(routeAnswer(matched)), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const result = await tool().handler(args);
    const text = result.content[0].text;
    return { asked, text, isError: result.isError === true, answer: result.isError === true ? null : JSON.parse(text) };
  } finally {
    globalThis.fetch = real;
  }
}

test("a symbol is asked for under the name the record holds", async () => {
  const table = [
    ["BTC", "BTCUSDT"],
    ["btc/usdt", "BTCUSDT"],
    ["BTC-USDT", "BTCUSDT"],
    ["BTCUSDT", "BTCUSDT"],
    ["龙虾", "龙虾USDT"],
    ["龙虾USDT", "龙虾USDT"],
    ["B-MONEY", "B-MONEYUSDT"],
    ["B-MONEYUSDT", "B-MONEYUSDT"],
    ["B-MONEY-USDT", "B-MONEYUSDT"],
    ["btc_usdt", "BTCUSDT"],
    ["H", "HUSDT"],
    /* A venue's own spelling of the USDT contract. */
    ["BTC-USDT-SWAP", "BTCUSDT"],
    ["btc-usdt-swap", "BTCUSDT"],
    /* A coin whose own name ends like a quote is a name, not a quote: no dash stands before it. */
    ["FDUSD", "FDUSDUSDT"],
    ["USDC", "USDCUSDT"],
  ];
  const { def } = tool();
  for (const [given, wanted] of table) {
    const args = z.object(def.inputSchema).parse({ symbol: given });
    const r = await call(args);
    assert.equal(r.isError, false, given);
    assert.equal(r.asked.length, 1, given);
    assert.equal(r.asked[0].searchParams.get("symbol"), wanted, given);
  }
});

test("a name the record cannot hold is an input error, and the route is not asked", async () => {
  /* The last six: another quote or contract word behind a dash. With USDT appended each would be asked for and come
   * back as zeros (until 1.1.18 the parameter's pattern refused every dash). */
  for (const symbol of ["BTC$", "X".repeat(30), "not a symbol!!", "/", "BTC-PERP", "BTC-USD", "btc-usdc", "BTC-USD-SWAP", "ETH-PERPETUAL", "BTC-SWAP-SWAP"]) {
    const r = await call({ symbol });
    assert.equal(r.isError, true, symbol);
    assert.equal(r.text, `Invalid input: "${symbol}" is not a symbol the liquidation record can hold. Use a contract name like BTCUSDT, or a coin name like BTC.`);
    assert.equal(r.asked.length, 0, symbol);
  }
});

test("a symbol without a row says that nothing matched before it says anything else; a call without a symbol does not", async () => {
  const none = await call({ symbol: "BTCC" }, 0);
  assert.ok(none.answer.note.startsWith("No row of BTCCUSDT is on file for these days. Either no liquidation of it was recorded on them, or the record holds no contract of that name: names are the venues' contract names, like BTCUSDT, so check the spelling. Recorded from the counted venues' public liquidation feeds"), none.answer.note);
  /* The note denies neither reading: a real contract with a quiet week gets the same zeros as a misspelt one. */
  assert.doesNotMatch(none.answer.note, /not that a venue reported no liquidation|nothing matched/);
  assert.equal(none.answer.rows_matched, 0);
  for (const r of [await call({ symbol: "BTC" }, 1), await call({}, 0)]) assert.ok(r.answer.note.startsWith("Recorded from the counted venues'"), r.answer.note);
  assert.match(tool().def.description, /When no row of a symbol is on file for the days asked, the note says so\.$/);
});

test("the chart link of a liquidation answer opens on a name the chart knows, and is left out for one it does not", async () => {
  assert.match((await call({ symbol: "eth" })).answer.provenance.chart_url, /\?s=ETHUSDT&/);
  for (const symbol of ["龙虾USDT", "B-MONEY"]) assert.equal("chart_url" in (await call({ symbol })).answer.provenance, false, symbol);
});

test("the symbol's JSON Schema carries lengths and no pattern", () => {
  const { symbol } = z.toJSONSchema(z.object(tool().def.inputSchema), { io: "input" }).properties;
  assert.equal(symbol.type, "string");
  assert.equal(symbol.minLength, 1);
  assert.equal(symbol.maxLength, 24);
  assert.equal("pattern" in symbol, false);
  assert.equal("allOf" in symbol, false);
});
