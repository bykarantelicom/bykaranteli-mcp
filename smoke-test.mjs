// Local smoke test: drives the built server over stdio with raw JSON-RPC.
// Not shipped in the npm package (dist/ only).
import { spawn } from "node:child_process";

const child = spawn("node", ["dist/index.js"], { stdio: ["pipe", "pipe", "pipe"] });
child.stderr.on("data", (d) => process.stderr.write(`[server] ${d}`));

let buf = "";
const pending = new Map();
child.stdout.on("data", (d) => {
  buf += d.toString();
  let idx;
  while ((idx = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, idx);
    buf = buf.slice(idx + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  }
});

let nextId = 1;
/* SMOKE_PACE_MS spaces out tool calls so a free key (30 requests a minute) can run the whole suite; 0 keeps the
 * old back-to-back behaviour for keys with a higher limit. */
const PACE_MS = Number(process.env.SMOKE_PACE_MS ?? 0);
async function rpc(method, params) {
  if (PACE_MS > 0 && method === "tools/call") await new Promise((r) => setTimeout(r, PACE_MS));
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    setTimeout(() => reject(new Error(`timeout on ${method}`)), 25_000);
  });
}
function notify(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
}

const failures = [];
function check(name, cond, detail) {
  if (cond) console.log(`PASS ${name}${detail ? ` · ${detail}` : ""}`);
  else {
    failures.push(name);
    console.log(`FAIL ${name}${detail ? ` · ${detail}` : ""}`);
  }
}

const init = await rpc("initialize", {
  protocolVersion: "2025-03-26",
  capabilities: {},
  clientInfo: { name: "smoke-test", version: "0.0.0" },
});
check("initialize", init.result?.serverInfo?.name === "bykaranteli", JSON.stringify(init.result?.serverInfo));
/* 1.1.2: the initialize answer carries the one-paragraph instructions (the hosted endpoint's text since 7 Nov 2026). */
check(
  "initialize carries instructions",
  typeof init.result?.instructions === "string" && init.result.instructions.includes("A free key is for evaluation") && init.result.instructions.includes("retry-after"),
  `${(init.result?.instructions ?? "").length} chars`,
);
notify("notifications/initialized", {});

const list = await rpc("tools/list", {});
const names = (list.result?.tools ?? []).map((t) => t.name).sort();
check("tools/list count", names.length === 74, names.join(","));
/* 0.31.0: the account tools act on the caller's own account. The writes are never called here (WRITE_TOOLS); the account reads
 * run only with a key (BYKARANTELI_API_KEY), since without one they answer with the key steps by design. */
const WRITE_TOOLS = new Set(["create_alert_recipe", "delete_alert_recipe", "add_watchlist_symbol", "remove_watchlist_symbol", "add_tracked_address", "remove_tracked_address", "save_hl_view_alert", "remove_hl_view_alert"]);
const ACCOUNT_READ_TOOLS = new Set(["list_alert_recipes", "list_watchlists", "parse_alert_text", "list_tracked_addresses", "list_hl_view_alerts"]);
const HAS_KEY = Boolean((process.env.BYKARANTELI_API_KEY ?? "").trim());
const tools = list.result?.tools ?? [];
check(
  "market tools annotated read-only and open-world",
  tools.filter((t) => !WRITE_TOOLS.has(t.name) && !ACCOUNT_READ_TOOLS.has(t.name)).every((t) => t.annotations?.readOnlyHint === true && t.annotations?.openWorldHint === true),
  "",
);
check("every tool has annotations.title equal to its title (directory portals read it there)", tools.every((t) => typeof t.annotations?.title === "string" && t.annotations.title === t.title), tools.filter((t) => t.annotations?.title !== t.title).map((t) => t.name).join(","));
check("account reads annotated read-only", tools.filter((t) => ACCOUNT_READ_TOOLS.has(t.name)).every((t) => t.annotations?.readOnlyHint === true), "");
check(
  "write tools annotated as writes, removals destructive",
  tools.filter((t) => WRITE_TOOLS.has(t.name)).length === WRITE_TOOLS.size &&
    tools.filter((t) => WRITE_TOOLS.has(t.name)).every((t) => t.annotations?.readOnlyHint === false && t.title.endsWith("(writes to your account)")) &&
    ["delete_alert_recipe", "remove_watchlist_symbol", "remove_tracked_address", "remove_hl_view_alert"].every((n) => tools.find((t) => t.name === n)?.annotations?.destructiveHint === true),
  "",
);

/* D14-12: every tool gets at least one default-argument call; a tool that
 * errors on its own defaults would otherwise ship silently broken. Runs
 * before the targeted assertions so their deeper checks still apply. */
const REQUIRED_ARGS = {
  get_metric_context: { metric: "fear_greed" },
  get_series: { metric: "oi", symbol: "BTC", period: "1h", limit: 24 },
  parse_alert_text: { text: "BTC funding above 0.05%" },
};
/* 0.35.0: a default call is a short first page. Claude Code caps one tool result at 25,000 tokens by default, and
 * the Connectors Directory asks for answers sized to the task; detail comes through each tool's own parameters. */
const DEFAULT_MAX_CHARS = 40_000;
/* 1.1.19: an answer that carries a provenance block says when its numbers were made. The names of the market tools whose
 * default answer gives no time of its own (provenance.generated_at null) are collected here and judged once. */
const missing = [];
for (const toolName of names) {
  if (WRITE_TOOLS.has(toolName)) continue;
  if (ACCOUNT_READ_TOOLS.has(toolName) && !HAS_KEY) {
    console.log(`SKIP call ${toolName} · no BYKARANTELI_API_KEY`);
    continue;
  }
  const r = await callAll(toolName, REQUIRED_ARGS[toolName] ?? {});
  check(`call ${toolName}`, !r.isError, r.isError ? r.text.slice(0, 100).replace(/\n/g, " ") : "");
  if (!r.isError) {
    check(`default size ${toolName}`, r.text.length <= DEFAULT_MAX_CHARS && !r.text.startsWith('{"truncated":true'), `${r.text.length} chars`);
    if (!ACCOUNT_READ_TOOLS.has(toolName)) {
      try {
        const provenance = JSON.parse(r.text).provenance;
        if (provenance && provenance.generated_at === null) missing.push(toolName);
      } catch {
        missing.push(`${toolName} (not JSON)`);
      }
    }
  }
}
check("every default answer states its own time", missing.length === 0, missing.join(", "));
async function callAll(name, args) {
  const r = await rpc("tools/call", { name, arguments: args });
  const text = r.result?.content?.[0]?.text ?? "";
  return { isError: r.isError ?? r.result?.isError ?? false, text };
}

async function call(name, args) {
  const r = await rpc("tools/call", { name, arguments: args ?? {} });
  const text = r.result?.content?.[0]?.text ?? "";
  return { isError: r.result?.isError ?? false, text, raw: r };
}

const indices = await call("get_market_indices");
check(
  "get_market_indices",
  !indices.isError && indices.text.includes("fearGreed") && indices.text.includes("generatedAt"),
  indices.text.slice(0, 80).replace(/\n/g, " "),
);
check("provenance on a market answer", !indices.isError && indices.text.includes('"provenance":{"source_page"'), "");

const liq = await call("get_liquidations", { symbol: "BTCUSDT", days: 3 });
check(
  "get_liquidations(BTCUSDT)",
  !liq.isError && liq.text.includes("long_liquidations_usd") && liq.text.includes("BTCUSDT"),
  liq.text.slice(0, 80).replace(/\n/g, " "),
);

const etf = await call("get_etf_flows", { asset: "BTC", days: 5 });
check(
  "get_etf_flows(BTC)",
  !etf.isError && etf.text.includes("net_inflow_usd") && etf.text.includes("BTC"),
  etf.text.slice(0, 80).replace(/\n/g, " "),
);
check(
  "get_etf_flows(BTC) calendar_years",
  !etf.isError && etf.text.includes('"calendar_years"') && etf.text.includes('"from_series_start"'),
  etf.text.slice(0, 80).replace(/\n/g, " "),
);

const heat = await call("get_funding_heatmap", { symbol: "btc" });
check(
  "get_funding_heatmap(btc)",
  !heat.isError && heat.text.includes("BTCUSDT") && heat.text.includes("fundingRatePct"),
  heat.text.slice(0, 80).replace(/\n/g, " "),
);

const pressure = await call("get_pressure_scores", { limit: 3 });
check(
  "get_pressure_scores(limit=3)",
  !pressure.isError && (pressure.text.match(/"symbol"/g) ?? []).length === 3,
  `symbols=${(pressure.text.match(/"symbol"/g) ?? []).length}`,
);

const bad = await call("get_liquidations", { symbol: "not a symbol!!" });
check("invalid symbol rejected", bad.isError === true, bad.text.slice(0, 70));

// LLM-typical spellings must normalize instead of erroring.
const slash = await call("get_funding_heatmap", { symbol: "BTC/USDT" });
check("BTC/USDT normalized", !slash.isError && slash.text.includes("BTCUSDT"), "");
const strWin = await call("get_liquidations", { symbol: "ETH", window_days: "3" });
check("string window_days coerced", !strWin.isError && strWin.text.includes("window_days"), "");

const arb = await call("get_funding_arbitrage");
check("get_funding_arbitrage", !arb.isError && arb.text.includes("netApr") && arb.text.includes('"trimmed"'), "");
const arbOne = await call("get_funding_arbitrage", { symbol: "BTC" });
const arbRows = arbOne.isError ? [] : JSON.parse(arbOne.text).rows ?? [];
check("get_funding_arbitrage(BTC) every leg", arbRows.length === 1 && arbRows[0].symbol === "BTCUSDT" && (arbRows[0].exchanges ?? []).length > 5, `legs=${arbRows[0]?.exchanges?.length}`);
/* 1.1.19: the route takes no symbol, so the chart link of a filtered call comes from the symbol asked for. */
const arbSol = await call("get_funding_arbitrage", { symbol: "SOL" });
const arbSolChart = arbSol.isError ? "" : JSON.parse(arbSol.text).provenance?.chart_url ?? "";
check("get_funding_arbitrage(SOL) links the chart of SOL", arbSolChart.includes("s=SOLUSDT"), arbSolChart || arbSol.text.slice(0, 80));

/* 1.1.19: the ranking of tokenized stocks by the part of the premium beyond the pool's own fee; both lists are empty
 * while the stock market is closed, so only their shape is judged. */
const premium = await call("get_tokenized_stocks", { view: "premium" });
const premiumBody = premium.isError ? {} : JSON.parse(premium.text);
check(
  "get_tokenized_stocks(view=premium) returns the two lists and the market's state",
  !premium.isError && premiumBody.view === "premium" && Array.isArray(premiumBody.above) && Array.isArray(premiumBody.below) && ["open", "closed"].includes(premiumBody.premium_state) && premiumBody.provenance?.source_page === "https://bykaranteli.com/tokenized-stocks" && premium.text.length < DEFAULT_MAX_CHARS,
  `state=${premiumBody.premium_state}, above=${premiumBody.above?.length}, below=${premiumBody.below?.length}, ${premium.text.length} chars${premium.isError ? ` · ${premium.text.slice(0, 80)}` : ""}`,
);

const venues = await call("get_venue_markets");
const venuesBody = venues.isError ? {} : JSON.parse(venues.text);
check(
  "get_venue_markets default returns data with trimmed",
  !venues.isError && !venuesBody.truncated && (venuesBody.rows ?? []).length === 30 && venuesBody.rows_total > 30 && Array.isArray(venuesBody.trimmed),
  `rows=${venuesBody.rows?.length} of ${venuesBody.rows_total}`,
);
const venuesMore = await call("get_venue_markets", { limit: 60 });
check("get_venue_markets(limit=60)", !venuesMore.isError && (JSON.parse(venuesMore.text).rows ?? []).length === 60, "");

const movers = await call("get_top_movers");
check("get_top_movers", !movers.isError && movers.text.includes("biggestOi24h"), "");

/* 1.1.14: the first pages that were missing. The quantum answer grows with every spent output of the newest snapshot
 * (88,000 characters on 6 Dec 2026); the leverage change log's head can be one morning of size edits; FX is a market
 * of two letters the tradfi tool's pattern refused. */
const quantum = await call("get_quantum_exposure");
const quantumBody = quantum.isError ? {} : JSON.parse(quantum.text);
const quantumEvents = quantumBody.latest?.movement_events;
const quantumCut = (quantumBody.trimmed ?? []).find((c) => c.field === "latest.movement_events");
check(
  "get_quantum_exposure default is a first page with the totals whole",
  !quantum.isError && Array.isArray(quantumEvents) && quantumEvents.length <= 10 && (quantumCut ? quantumCut.returned === quantumEvents.length && quantumCut.total > 10 : true) && typeof quantumBody.movement_since_recording === "object" && Array.isArray(quantumBody.movement_days) && Array.isArray(quantumBody.series),
  `events=${quantumEvents?.length} of ${quantumCut?.total ?? quantumEvents?.length}, ${quantum.text.length} chars`,
);
/* The day's row of movement_days counts every spent output of the newest snapshot: the page is the first 10 of them,
 * or all of them on a day with fewer. */
const quantumDay = (quantumBody.movement_days ?? []).find((d) => d.date === quantumBody.latest?.date);
check("get_quantum_exposure page agrees with the day's count", !quantum.isError && (quantumEvents?.length ?? -1) === Math.min(10, quantumDay?.outputs ?? 0) && (quantumCut ? quantumCut.total === quantumDay?.outputs : true), `day=${quantumDay?.outputs ?? 0}`);
const quantumMore = await call("get_quantum_exposure", { limit: 50 });
const quantumMoreEvents = quantumMore.isError ? [] : JSON.parse(quantumMore.text).latest?.movement_events ?? [];
check("get_quantum_exposure(limit=50)", !quantumMore.isError && !quantumMore.text.startsWith('{"truncated":true') && quantumMoreEvents.length === Math.min(50, quantumDay?.outputs ?? 0) && JSON.stringify(quantumMoreEvents.slice(0, quantumEvents?.length ?? 0)) === JSON.stringify(quantumEvents ?? []) && quantumMore.text.length <= 70_000, `events=${quantumMoreEvents.length}, ${quantumMore.text.length} chars`);

const tiers = await call("get_leverage_tiers");
const tiersWhole = await call("get_leverage_tiers", { limit: 300 });
const tiersPage = tiers.isError ? [] : JSON.parse(tiers.text).changes ?? [];
const tiersLog = tiersWhole.isError ? [] : JSON.parse(tiersWhole.text).changes ?? [];
const isMove = (r) => r.kind === "max_leverage_change";
const movesAll = tiersLog.filter(isMove).length;
const movesWanted = tiersLog.length <= 30 ? movesAll : Math.min(movesAll, Math.max(15, 30 - (tiersLog.length - movesAll)));
const tiersIds = new Set(tiersPage.map((r) => JSON.stringify(r)));
check(
  "get_leverage_tiers default keeps the change log's share of leverage moves, in the list's order",
  !tiers.isError && !tiersWhole.isError && tiersPage.length === Math.min(30, tiersLog.length) && tiersPage.filter(isMove).length === movesWanted && JSON.stringify(tiersLog.filter((r) => tiersIds.has(JSON.stringify(r)))) === JSON.stringify(tiersPage),
  `page=${tiersPage.length} of ${tiersLog.length}, moves=${tiersPage.filter(isMove).length} of ${movesAll}`,
);

const fx = await call("get_tradfi_board", { market: "fx" });
const fxBody = fx.isError ? {} : JSON.parse(fx.text);
const fxRows = fxBody.rows;
const fxOnBoard = (fxBody.by_market ?? []).find((m) => m.market === "FX")?.count ?? 0;
check("get_tradfi_board(market=fx) is taken and returns the board's FX contracts", !fx.isError && Array.isArray(fxRows) && Array.isArray(fxBody.by_market) && fxRows.length === Math.min(30, fxOnBoard) && fxRows.every((r) => r.market === "FX"), `rows=${fxRows?.length} of ${fxOnBoard} on the board${fx.isError ? ` · ${fx.text.slice(0, 80)}` : ""}`);

/* 1.1.17: venue coinbase_us answers with the stock and index perpetual futures of Coinbase Derivatives, the US
 * exchange, from the site's record of the exchange's product list. An 8 hour funding figure stands only on a
 * contract whose session is open; a contract by its code answers that one row. */
const us = await call("get_tradfi_board", { venue: "coinbase_us" });
const usBody = us.isError ? {} : JSON.parse(us.text);
const usRows = usBody.rows;
check(
  "get_tradfi_board(venue=coinbase_us) returns the US exchange's stock and index contracts",
  !us.isError && usBody.venue === "coinbase_derivatives" && Array.isArray(usRows) && usRows.length > 0 && usRows.length <= 30 && usRows.every((r) => r.tradfi === true && (r.funding_rate_8h_pct === null || r.session_open === true)) && usBody.provenance?.source_page === "https://bykaranteli.com/tradfi" && us.text.length <= DEFAULT_MAX_CHARS,
  `rows=${usRows?.length} of ${usBody.rows_total}, bucket ${usBody.as_of}, chars=${us.text.length}${us.isError ? ` · ${us.text.slice(0, 80)}` : ""}`,
);
const usCode = Array.isArray(usRows) && usRows[0] ? usRows[0].code : "AAPL";
const usOne = await call("get_tradfi_board", { venue: "coinbase_us", symbol: usCode });
const usOneRows = usOne.isError ? [] : JSON.parse(usOne.text).rows;
check(`get_tradfi_board(venue=coinbase_us, symbol=${usCode}) returns that contract`, !usOne.isError && Array.isArray(usOneRows) && usOneRows.length === 1 && usOneRows[0].code === usCode, `rows=${usOneRows?.length}`);
/* PEP is the exchange's code of its PEPE contract and the ticker of PepsiCo: the tool answers with the stock or with
 * nothing, never with a crypto contract. */
const usPep = await call("get_tradfi_board", { venue: "coinbase_us", symbol: "PEP" });
const usPepRows = usPep.isError ? null : JSON.parse(usPep.text).rows;
check("get_tradfi_board(venue=coinbase_us, symbol=PEP) never answers with a crypto contract", Array.isArray(usPepRows) && usPepRows.every((r) => r.tradfi === true && r.class !== "crypto"), `rows=${usPepRows?.map((r) => `${r.code}:${r.class}`).join(",")}`);
const usMarket = await call("get_tradfi_board", { venue: "coinbase_us", market: "EQUITY" });
check("get_tradfi_board(venue=coinbase_us, market=...) is refused as an input error", usMarket.isError && /^Invalid input: market filters the Binance board/.test(usMarket.text), usMarket.text.slice(0, 80));

child.kill();

/* 1.0.0 (SDK 2.x): the same server answers the 2026-07-28 revision. A second process, because the opening exchange
 * pins a stdio connection to one era: this one opens with `server/discover` carrying the per-request envelope and
 * stays modern (an `initialize` on it is refused with the supported versions), the first one opened with `initialize`
 * and stayed on the 2025-era revision it asked for. Modern results carry resultType, the cache fields on the cacheable
 * ones (tools/list, server/discover) and the server identity in _meta. */
const ENVELOPE = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "smoke-test", version: "0.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};
const modern = spawn("node", ["dist/index.js"], { stdio: ["pipe", "pipe", "pipe"] });
modern.stderr.on("data", (d) => process.stderr.write(`[server 2026] ${d}`));
let mbuf = "";
const mpending = new Map();
modern.stdout.on("data", (d) => {
  mbuf += d.toString();
  let idx;
  while ((idx = mbuf.indexOf("\n")) >= 0) {
    const line = mbuf.slice(0, idx);
    mbuf = mbuf.slice(idx + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && mpending.has(msg.id)) {
      mpending.get(msg.id)(msg);
      mpending.delete(msg.id);
    }
  }
});
async function mrpc(method, params) {
  if (PACE_MS > 0 && method === "tools/call") await new Promise((r) => setTimeout(r, PACE_MS));
  const id = nextId++;
  return new Promise((resolve, reject) => {
    mpending.set(id, resolve);
    modern.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...(params ?? {}), _meta: ENVELOPE } }) + "\n");
    setTimeout(() => reject(new Error(`timeout on ${method} (2026-07-28)`)), 25_000);
  });
}
const discover = await mrpc("server/discover", {});
check("2026-07-28 server/discover", Array.isArray(discover.result?.supportedVersions) && discover.result.supportedVersions.includes("2026-07-28") && discover.result.resultType === "complete" && discover.result._meta?.["io.modelcontextprotocol/serverInfo"]?.name === "bykaranteli", JSON.stringify(discover.result ?? discover.error).slice(0, 160));
check("2026-07-28 server/discover carries the cache fields", typeof discover.result?.ttlMs === "number" && typeof discover.result?.cacheScope === "string", "");
const mlist = await mrpc("tools/list", {});
const mnames = (mlist.result?.tools ?? []).map((t) => t.name).sort();
check("2026-07-28 tools/list is the same catalogue", mnames.length === names.length && mnames.every((n, i) => n === names[i]) && mlist.result.resultType === "complete" && typeof mlist.result.ttlMs === "number", `${mnames.length} tools`);
check("2026-07-28 tools/list documents equal the 2025-era ones", JSON.stringify(mlist.result?.tools) === JSON.stringify(tools), "");
const mcall = await mrpc("tools/call", { name: "get_market_indices", arguments: {} });
check("2026-07-28 tools/call get_market_indices", mcall.result?.resultType === "complete" && !mcall.result?.isError && (mcall.result?.content?.[0]?.text ?? "").includes("fearGreed"), (mcall.result?.content?.[0]?.text ?? JSON.stringify(mcall.error ?? "")).slice(0, 100).replace(/\n/g, " "));
const mbad = await mrpc("tools/call", { name: "get_liquidations", arguments: { symbol: "not a symbol!!" } });
check("2026-07-28 invalid symbol rejected as a tool error", mbad.result?.isError === true && mbad.result?.resultType === "complete", (mbad.result?.content?.[0]?.text ?? "").slice(0, 70));
const minit = await modernInit();
check("2026-07-28 connection refuses the 2025 handshake with the supported list", minit.error?.code === -32022 && Array.isArray(minit.error?.data?.supported), JSON.stringify(minit.error ?? minit.result).slice(0, 120));
async function modernInit() {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    mpending.set(id, resolve);
    modern.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "smoke-test", version: "0.0.0" } } }) + "\n");
    setTimeout(() => reject(new Error("timeout on initialize (2026-07-28 connection)")), 25_000);
  });
}
modern.kill();
console.log(failures.length === 0 ? "\nALL SMOKE TESTS PASSED" : `\n${failures.length} FAILURES: ${failures.join(", ")}`);
process.exit(failures.length === 0 ? 0 : 1);
