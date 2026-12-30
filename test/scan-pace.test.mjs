import assert from "node:assert/strict";
import { test } from "node:test";

import { registerByKaranteliTools } from "../dist/tools.js";

/* The pace of the Hyperliquid position scan is a measured figure of the site, and it moves: 20 to 25 minutes on
 * 24 November 2026, 30 to 35 minutes on 30 December 2026 for the accounts outside the largest. Until 1.1.19 the two
 * tools typed the figure and its day into their descriptions, so every new measurement needed a release of this
 * package. Since 1.1.20 a description says where the figure is read (the answer's note, which the route writes from
 * the site's one constant), and this file holds both halves: no tool types the figure, and the note reaches the
 * reader whole at every level of detail. Nothing here reaches a network. */
const BASE = "http://127.0.0.1:1";
const POINTER = "the answer's note gives the measured interval and its day";
/* The note as the route writes it; the figure and the day stand only here, in a fixture. */
const NOTE = "Hyperliquid accounts with $250K or more in open perpetual positions, read in turn: the largest accounts every 5 minutes, the others every 30 to 35 minutes (measured on 30 December 2026; the venue's request limit sets the pace).";

function tools() {
  const map = new Map();
  registerByKaranteliTools({ registerTool: (name, def, handler) => map.set(name, { def, handler }) }, { baseUrl: BASE, publicUrl: "https://bykaranteli.com", version: "test" });
  return map;
}

async function call(name, args, answerOf) {
  const { handler } = tools().get(name);
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    const path = String(url).slice(BASE.length);
    asked.push(path);
    return new Response(JSON.stringify(answerOf(path)), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const result = await handler(args);
    return { asked, answer: JSON.parse(result.content[0].text), isError: result.isError === true };
  } finally {
    globalThis.fetch = real;
  }
}

const TYPED_INTERVAL = /every \d+ to \d+ minutes/;
const TYPED_DAY = /measured (on )?\d/;

test("the two Hyperliquid tools say where the scan's interval is read and type no figure of it", () => {
  const all = tools();
  for (const name of ["get_hl_whales", "get_hl_positions"]) {
    const description = all.get(name).def.description;
    assert.ok(description.includes(POINTER), `${name} does not send the reader to the answer's note`);
    assert.ok(description.includes("the largest accounts every 5 minutes"), `${name} no longer says the one figure that is a design constant`);
    assert.doesNotMatch(description, TYPED_INTERVAL, `${name} types an interval`);
    assert.doesNotMatch(description, TYPED_DAY, `${name} types the day of a measurement`);
  }
});

test("no tool of the package types a measured interval of the scan or the day it was measured", () => {
  for (const [name, { def }] of tools()) {
    const text = [def.title ?? "", def.description ?? ""].join(" ");
    assert.doesNotMatch(text, TYPED_INTERVAL, `${name} types an interval`);
    assert.doesNotMatch(text, /measured on \d{1,2} (January|February|March|April|May|June|July|August|September|October|November|December) \d{4}[^.]*request limit/, `${name} types the day the scan was measured`);
  }
});

/* A board the size of a real answer, so that the default and the compact page really cut something. */
const coins = Array.from({ length: 60 }, (_, i) => ({ coin: `C${i}`, long_usd: 1_000_000 - i, short_usd: 900_000 - i, accounts: 40 }));
const positions = Array.from({ length: 220 }, (_, i) => ({ address: `0x${String(i).padStart(40, "0")}`, coin: `C${i % 60}`, side: i % 2 ? "long" : "short", notional_usd: 5_000_000 - i * 1000 }));
const whales = { generated_at: "2026-12-30T18:45:00.000Z", note: NOTE, by_coin: coins, positions };
/* The price map of one coin: some 480 bands over the two sides, as the BTC map has had since the scan widened on
 * 21 Nov 2026 (about 46,000 characters; a map several times that size is answered with the size notice and no page). */
const band = (i, side) => ({ price: side === "long" ? 90_000 - i * 50 : 90_000 + i * 50, distance_pct: (side === "long" ? -1 : 1) * i * 0.055, notional_usd: 2_000_000 - i * 100, accounts: 3 });
const book = {
  generated_at: "2026-12-30T18:45:00.000Z",
  note: NOTE,
  coin: "BTC",
  mark: 90_000,
  long: Array.from({ length: 240 }, (_, i) => band(i, "long")),
  short: Array.from({ length: 240 }, (_, i) => band(i, "short")),
  hourly: Array.from({ length: 200 }, (_, i) => ({ h: `2026-12-${String(14 + Math.floor(i / 24)).padStart(2, "0")}T${String(i % 24).padStart(2, "0")}:00:00Z`, long_usd: 1e9, short_usd: 9e8 })),
};

test("get_hl_whales carries the route's note whole at every level of detail", async () => {
  for (const args of [{}, { detail: "compact" }, { detail: "full" }, { coin: "BTC" }, { limit: 5 }]) {
    const { answer, isError, asked } = await call("get_hl_whales", args, () => whales);
    assert.equal(isError, false, JSON.stringify(args));
    assert.equal(asked.length, 1);
    assert.ok(asked[0].startsWith("/api/public/hyperliquid-whales"), asked[0]);
    assert.equal(answer.note, NOTE, `the note was cut or dropped with ${JSON.stringify(args)}`);
  }
});

test("get_hl_positions carries the route's note whole at every level of detail", async () => {
  for (const args of [{}, { detail: "compact" }, { detail: "full" }, { coin: "BTC", hours: 720 }]) {
    const { answer, isError, asked } = await call("get_hl_positions", args, () => book);
    assert.equal(isError, false, JSON.stringify(args));
    assert.ok(asked.every((path) => path.startsWith("/api/public/hyperliquid-positions")), asked.join(" "));
    assert.equal(answer.note, NOTE, `the note was cut or dropped with ${JSON.stringify(args)}`);
  }
});
