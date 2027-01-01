/**
 * Tool registrations for the ByKaranteli MCP server, transport-agnostic.
 * The stdio bin (index.ts) and the hosted Streamable HTTP endpoint on
 * bykaranteli.com both call registerByKaranteliTools on their own server
 * instance, so every tool has exactly one definition.
 */

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod/v4";

import { COMPACT_RULES, type CompactToolName, compactValue } from "./compact.js";
import { buildProvenance, pageForApiPath } from "./provenance.js";

export type RegisterOptions = {
  /** Override the API origin used for OUTBOUND fetches (the hosted endpoint
   * points this at the container-internal origin). */
  baseUrl?: string;
  /** Origin used in citations returned to the caller. Defaults to baseUrl.
   * The hosted endpoint must set this, otherwise every response cites the
   * container-internal address, which is useless to the agent reading it. */
  publicUrl?: string;
  /** Version string for the outbound user-agent. */
  version?: string;
  /** Account API key (bk_...) sent as Authorization: Bearer on every fetch.
   * Since 2026-09-10 the public API asks programs for one; a free key comes
   * with any verified account (https://bykaranteli.com/dashboard/api) and paid
   * plans raise the rate and unlock member depth. Falls back to the
   * BYKARANTELI_API_KEY environment variable. */
  apiKey?: string;
  /** Per-call Authorization value, for hosts that forward their caller's key
   * (the hosted endpoint). Takes precedence over apiKey when it returns one. */
  authorizationProvider?: () => string | undefined;
  /** Extra request headers for every outbound fetch, read per call (1.1.0): the hosted AI desk marks the member depth
   * of the signed-in member it answers for. Never a credential; those go through apiKey or authorizationProvider. */
  headersProvider?: () => Record<string, string> | undefined;
};

export function registerByKaranteliTools(target: McpServer, options?: RegisterOptions): void {
  /* Directory portals read a tool's display name from annotations.title (the MCP 2025-03-26 field), not from the
   * top-level title (2025-06-18): every tool carries both, the same text (Connectors Directory review, 2026-10-11).
   * The hints stay exactly as each tool declares them. The caller's server object is not modified. */
  type ToolDef = { title?: string; annotations?: Record<string, unknown> } & Record<string, unknown>;
  const withTitle = (def: ToolDef): ToolDef =>
    def.title && !(def.annotations && "title" in def.annotations) ? { ...def, annotations: { ...(def.annotations ?? {}), title: def.title } } : def;
  const server = {
    registerTool: (name: string, def: ToolDef, handler: unknown) =>
      (target.registerTool as unknown as (n: string, d: ToolDef, h: unknown) => unknown).call(target, name, withTitle(def), handler),
  } as unknown as McpServer;
  const BASE_URL = (options?.baseUrl ?? process.env.BYKARANTELI_BASE_URL ?? "https://bykaranteli.com").replace(/\/+$/, "");
  const PUBLIC_URL = (options?.publicUrl ?? process.env.BYKARANTELI_PUBLIC_URL ?? "https://bykaranteli.com").replace(/\/+$/, "");
  const USER_AGENT = `bykaranteli-mcp/${options?.version ?? "dev"} (+https://github.com/bykarantelicom/bykaranteli-mcp)`;
  const TIMEOUT_MS = 15_000;
  const STATIC_KEY = (options?.apiKey ?? process.env.BYKARANTELI_API_KEY ?? "").trim();
  /* headersProvider output, lower-cased, without anything that could carry a credential or change the exchange:
   * the fixed headers and the forwarded authorization always win (package review 24 Oct 2026). */
  const BLOCKED_EXTRA = new Set(["authorization", "proxy-authorization", "cookie", "x-api-key", "accept", "user-agent", "host", "content-type", "content-length"]);
  const extraHeaders = (): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(options?.headersProvider?.() ?? {})) {
      const key = k.toLowerCase();
      if (!BLOCKED_EXTRA.has(key) && typeof v === "string") out[key] = v;
    }
    return out;
  };
  const authorizationFor = (): string | undefined => {
    /* A host that forwards its callers' keys (authorizationProvider) never falls back to a static key: on the
     * hosted endpoint that fallback would have let every keyless caller act as whatever key the process held
     * (security review 2026-09-30). The static key is for a local stdio server with one owner. */
    if (options?.authorizationProvider) return options.authorizationProvider() || undefined;
    return STATIC_KEY ? `Bearer ${STATIC_KEY}` : undefined;
  };

// Read-only GET tools over an open-world public API, all of them.
const READ_ONLY = { readOnlyHint: true, openWorldHint: true } as const;

/** Invalid tool input (not a network problem): no retry hint in the error. */
class InputError extends Error {}

async function fetchJson(path: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`${path} timed out after ${TIMEOUT_MS / 1000}s`)),
    TIMEOUT_MS,
  );
  try {
    const authorization = authorizationFor();
    const res = await fetch(`${BASE_URL}${path}`, {
      signal: controller.signal,
      headers: {
        accept: "application/json",
        "user-agent": USER_AGENT,
        ...extraHeaders(),
        ...(authorization ? { authorization } : {}),
      },
    });
    if (!res.ok) {
      /* Carry the route's own error body (audit P3 #412): "HTTP 400" alone
       * hid the actual reason (unknown metric, bad symbol...). */
      const body = (await res.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 2000);
      throw new Error(`${path} returned HTTP ${res.status}${body ? `: ${body}` : ""}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
};

/* Every answer carries where it came from and when (README promise; audit
 * P3 #416): routes that already emit these keep their own values. Since
 * 0.31.0 a provenance block rides along too (src/provenance.ts): source page,
 * API path, the answer's own timestamp, fetch time, venues, full or sampled
 * coverage, stale feeds, first recorded day and the proof page, each only
 * when the answer carries it. The page map (stems whose page has another
 * name) moved there as well. chartSymbol (1.1.19): the symbol a handler
 * filtered the answer to when the request does not carry it, so that
 * chart_url opens on that symbol while api_path stays the request made. */
function provenanceFor(data: unknown, path: string, page?: string, chartSymbol?: string) {
  return buildProvenance(data, { apiPath: path, sourcePage: `${PUBLIC_URL}${page ?? pageForApiPath(path)}`, fetchedAt: new Date().toISOString(), chartSymbol });
}

function withProvenance(data: unknown, path: string): unknown {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const record = data as Record<string, unknown>;
  const provenance = provenanceFor(record, path);
  /* 1.1.19 (27 Dec 2026): generatedAt is the route's own time under whichever name it gives it, and is left out when
   * the route gives none. Until 1.1.18 the moment of the call stood in for it: a route read once a day and stamped
   * as_of (the leverage ladders: 05:01 UTC) carried the time of the request at the top of its answer (21:28 UTC) and
   * its own in the provenance block, two times for one reading, and a route without any stamp looked seconds old
   * whatever the age of its rows. The moment of the call has its own name, provenance.fetched_at. */
  const at = typeof record.generatedAt === "string" ? record.generatedAt : provenance.generated_at;
  return {
    ...record,
    ...(at !== null ? { generatedAt: at } : {}),
    source: typeof record.source === "string" ? record.source : `${PUBLIC_URL}${pageForApiPath(path)}`,
    provenance,
  };
}

/* Compact JSON (pretty-printing cost ~35% of the budget) and a hard ceiling:
 * a few argument combinations produced 400k+ characters, more than an LLM
 * context window, with no signal that anything was cut (audit 2026-09-04
 * #41). Above the ceiling the tool answers with guidance instead of a
 * payload the caller could not use anyway. */
const MAX_RESULT_CHARS = 100_000;

function ok(data: unknown): ToolResult {
  const text = JSON.stringify(data);
  if (text.length <= MAX_RESULT_CHARS) return { content: [{ type: "text", text }] };
  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        truncated: true,
        chars: text.length,
        limit: MAX_RESULT_CHARS,
        note: "Result too large for one context window. Narrow the call: a single symbol, fewer hours or days, a smaller limit, or detail \"compact\" where the tool offers it, then call again.",
      }),
    }],
  };
}

/* Short default answers (0.35.0). The Connectors Directory asks tools to be frugal with tokens and Claude Code caps one
 * tool result at 25,000 tokens by default (MAX_MCP_OUTPUT_TOKENS); twenty boards answered 48k to 234k characters on a
 * call without arguments, one of them nothing but the ceiling note. A call without the detail parameters now returns
 * a first page, and `trimmed` names every list it shortened, how many items it kept of how many and the parameter
 * that returns the rest, so nothing is cut silently. Nothing is recomputed: items are kept or left out as the route
 * sent them. Provenance is built from the full route answer before the cut, so its venues still describe everything
 * the route read. */
type Rec = Record<string, unknown>;
type Cut = { field: string; returned: number; total: number; more: string };

const isRec = (v: unknown): v is Rec => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

class Trim {
  readonly cuts: Cut[] = [];
  /** The first n items in the route's own order; anything that is not a longer list passes through. */
  head(value: unknown, n: number, field: string, more: string): unknown {
    if (!Array.isArray(value) || value.length <= n) return value;
    this.cuts.push({ field, returned: n, total: value.length, more });
    return value.slice(0, n);
  }
  /** One entry for a cut spread over several lists (a field inside every row). */
  note(field: string, returned: number, total: number, more: string): void {
    if (returned < total) this.cuts.push({ field, returned, total, more });
  }
}

/* The answer with provenance already attached, shortened by `cut`; rows_total and rows_returned describe the main
 * list when it is named (a route that already counts its rows keeps its own rows_total). */
function trimmedAnswer(full: unknown, cut: (rec: Rec, t: Trim) => void, rowsField?: string): unknown {
  if (!isRec(full)) return full;
  const rec: Rec = { ...full };
  const total = rowsField && Array.isArray(rec[rowsField]) ? (rec[rowsField] as unknown[]).length : undefined;
  const t = new Trim();
  cut(rec, t);
  if (rowsField && total !== undefined && Array.isArray(rec[rowsField])) {
    if (rec.rows_total === undefined) rec.rows_total = total;
    rec.rows_returned = (rec[rowsField] as unknown[]).length;
  }
  return t.cuts.length > 0 ? { ...rec, trimmed: t.cuts } : rec;
}

function compact(data: unknown, path: string, cut: (rec: Rec, t: Trim) => void, rowsField?: string): unknown {
  return trimmedAnswer(withProvenance(data, path), cut, rowsField);
}

/* detail (1.1.0, the AI desk on bykaranteli.com and any client that wants a smaller answer): "full" is the whole route
 * answer, "compact" a shorter page than the default one (src/compact.ts: fewer rows, rounded figures, long text cut,
 * grids left out, every cut named in `trimmed`), omitted the default first page. get_liqmap and get_coverage keep
 * their older boolean, where true means full. */
type Detail = "compact" | "full" | boolean | undefined;
const DETAIL = z
  .union([z.boolean(), z.enum(["compact", "full"])])
  .optional()
  .describe('Optional. "compact": a shorter page than the default (fewer rows, newest points kept, rounded figures, long text cut, grids left out; every cut named in trimmed). "full" or true: the whole route answer, still under the 100,000 character ceiling (the largest boards answer the ceiling note then: narrow them with symbol, limit or days instead). Omitted or false: the default first page.');
const wantsFull = (d: Detail): boolean => d === true || d === "full";
const wantsCompact = (d: Detail): boolean => d === "compact";
/** ok(page), or ok(the compact page) when the caller asked for detail \"compact\": rounding, text and grid rules of
 * src/compact.ts; the lists were cut by the handler. */
function okDetail(name: CompactToolName, detail: Detail, page: unknown): ToolResult {
  return ok(wantsCompact(detail) ? compactValue(page, COMPACT_RULES[name]).value : page);
}

/** The first page of the leverage change log (1.1.14). The route's list is newest first, and a day of size edits can
 * fill its whole head: up to half of the n rows are moves of max leverage and the rest the newest other edits, each
 * kind taking the room the other leaves unused, and the rows keep the route's order. The shares are those of the
 * site's own list (web: leverage-view.ts sharedChangeLog); a test of the web holds the two together, so the page and
 * the tool shorten one list the same way. */
function sharedChanges(rows: unknown[], n: number): unknown[] {
  if (rows.length <= n) return rows;
  const isMove = (r: unknown): boolean => isRec(r) && r.kind === "max_leverage_change";
  const moves = rows.filter(isMove).length;
  const others = rows.length - moves;
  const nMoves = Math.min(moves, Math.max(Math.floor(n / 2), n - others));
  const nOthers = Math.min(others, n - nMoves);
  /* By position: the first nMoves moves and the first nOthers other edits, as the list has them. */
  let seenMoves = 0;
  let seenOthers = 0;
  return rows.filter((r) => (isMove(r) ? seenMoves++ < nMoves : seenOthers++ < nOthers));
}

/** The newest `days` distinct dates of rows carrying a `date` field, in the route's order. */
function newestDates(rows: unknown[], days: number): Set<string> {
  const dates = [...new Set(rows.map((r) => (isRec(r) ? String(r.date) : "")))].filter(Boolean).sort().reverse();
  return new Set(dates.slice(0, days));
}

function fail(err: unknown): ToolResult {
  const message = err instanceof Error ? err.message : String(err);
  const permanent = /returned HTTP 4\d\d/.test(message);
  const text =
    err instanceof InputError
      ? `Invalid input: ${message}`
      : permanent
        ? `Error fetching data from bykaranteli.com: ${message}. This is a permanent error for these inputs (wrong parameter or route), not a transient one; retrying will not help.`
        : `Error fetching data from bykaranteli.com: ${message}. Transient errors usually resolve on retry.`;
  return {
    content: [{ type: "text", text }],
    isError: true,
  };
}

const SYMBOL_RE = /^[A-Z0-9]{5,20}$/;

function normalizeSymbol(raw: string): string {
  // Accept the spellings models actually produce: "BTC/USDT", "btc-usdt",
  // "BTC USDT", bare "BTC". Strip separators, then expand to the USDT perp.
  const s = raw.trim().toUpperCase().replace(/[\s/_-]+/g, "");
  const expanded = s.endsWith("USDT") ? s : `${s}USDT`;
  if (!SYMBOL_RE.test(expanded)) {
    throw new InputError(`"${raw}" is not a valid symbol. Use a Binance USDT-M perp symbol like BTCUSDT or a coin name like BTC.`);
  }
  return expanded;
}

/** A symbol the way the liquidation record writes it (1.1.19): the venues' contract names, which can hold a dash
 * (B-MONEYUSDT) or Han characters, so normalizeSymbol above does not serve here (it strips every dash and takes letters
 * and digits alone). Upper case, without spaces, slashes and underscores. A venue's own spelling of the USDT contract
 * is read as the record's name: the dash of a trailing -USDT is a separator and goes, and so does a -SWAP behind it
 * (BTC-USDT-SWAP is BTCUSDT). Any other dash is part of the name. A name that ends in a dash and another quote or
 * contract word (BTC-USD, BTC-USDC, BTC-PERP) is refused: every name on file ends in USDT, and with USDT appended such
 * a name would come back as zeros, which read as a quiet market. The last check is the route's own rule: what it
 * refuses is not asked for. */
const LIQUIDATION_SYMBOL_RE = /^[A-Z0-9\p{Script=Han}-]{2,24}$/u;
const LIQUIDATION_OTHER_CONTRACT_RE = /-(?:USD|USDC|PERP|PERPETUAL|SWAP|FUTURES)$/;
function liquidationSymbol(raw: string): string {
  const s = raw.toUpperCase().replace(/[\s/_]+/g, "").replace(/-SWAP$/, "").replace(/-USDT$/, "USDT");
  const expanded = s.endsWith("USDT") ? s : `${s}USDT`;
  if (!s || LIQUIDATION_OTHER_CONTRACT_RE.test(s) || !LIQUIDATION_SYMBOL_RE.test(expanded)) {
    throw new InputError(`"${raw}" is not a symbol the liquidation record can hold. Use a contract name like BTCUSDT, or a coin name like BTC.`);
  }
  return expanded;
}

server.registerTool(
  "get_market_indices",
  {
    title: "Crypto market indices (Fear & Greed, BTC dominance, euphoria)",
    description:
      "Call this when the user asks about overall crypto market sentiment or macro state: the Fear & Greed index (today and yesterday), Bitcoin dominance percentage, total market cap, or the Retail Euphoria composite. Live values refreshed about every 30 minutes.",
    inputSchema: {},
    annotations: READ_ONLY,
  },
  async () => {
    try {
      const d = (await fetchJson("/api/public/indices")) as Record<string, unknown>;
      // Trim heavy internals (weights/contributions) but keep the readable parts.
      const euphoria = d.euphoria as Record<string, unknown> | undefined;
      return ok({
        generatedAt: d.generatedAt,
        fearGreed: d.fearGreed,
        global: d.global,
        stablecoins: d.stablecoins,
        euphoria: euphoria
          ? {
              score: euphoria.score,
              regime: euphoria.regime,
              regimeLabel: euphoria.regimeLabel,
              explainer: euphoria.explainer,
            }
          : undefined,
        source: `${PUBLIC_URL}/indices`,
        provenance: provenanceFor(d, "/api/public/indices", "/indices"),
      });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_liquidations",
  {
    title: "Crypto liquidations: daily long/short totals per symbol and exchange",
    description:
      "Call this when the user asks how much was liquidated in crypto futures, whether longs or shorts got flushed, or for liquidation history. Returns daily long and short liquidation totals in USD per symbol and exchange, recorded from ByKaranteli's own stream collectors on every liquidation venue it counts, listed on bykaranteli.com/coverage (recorded events, a floor, not estimates). One row per finalized UTC day, symbol and exchange; history begins 2026-07-30 and grows daily. Without symbol, rows holds the first 30 rows (newest day, largest first) while summary covers every matching row; pass symbol or limit (up to 400) for more rows. When no row of a symbol is on file for the days asked, the note says so.",
    inputSchema: {
      /* 1.1.19: no pattern here; the handler reads the name. A JSON Schema pattern reaches a client without its flags, and
       * one that runs a Unicode class without the u flag could refuse BTCUSDT itself. The old pattern (letters and digits)
       * refused names the record can hold. */
      symbol: z.string().trim().min(1).max(24).optional().describe("Optional symbol filter like BTCUSDT or ETHUSDT; a bare BTC works too. Omit for all symbols."),
      days: z.number().int().min(1).max(90).optional().describe("How many most recent days to return (default 7)."),
      limit: z.coerce.number().int().min(1).max(400).optional().describe("Optional. Rows to return, newest day first and largest first within a day (default 30 without symbol, 400 with one)."),
    },
    annotations: READ_ONLY,
  },
  async ({ symbol, days, limit }: { symbol?: string; days?: number; limit?: number }) => {
    try {
      const wantDays = days ?? 7;
      /* Bare "BTC" is accepted like every other tool (audit P3 #414). */
      const wantSymbol = symbol ? liquidationSymbol(symbol) : undefined;
      /* 0.35.0: 30 rows without a symbol (the 400-row page was 78k characters); a symbol keeps the old 400. */
      const MAX_ROWS = limit ?? (wantSymbol ? 400 : 30);
      /* 1.1.16: the route answers the question. Until 1.1.15 this tool downloaded the whole liquidations-daily
       * dataset at every call and filtered it here: 298,069 rows and 57 MB of JSON on 17 December 2026 for an answer
       * of thirty rows, four to six seconds a call, and a timeout whenever the file was not ready within 15 seconds.
       * The route reads the same table and answers what this handler computed, dollar for dollar: the newest days on
       * file, the totals and the sums per day over EVERY matching row before the row cap (a symbol-less 7-day call
       * matches some 18,000 rows; returning only the first 400 used to understate the weekly total 11.5x with no
       * warning in the payload, audit 2026-08-20 P1-67), and the largest rows, newest day first. */
      const query = new URLSearchParams({ days: String(wantDays) });
      if (wantSymbol) query.set("symbol", wantSymbol);
      query.set("limit", String(MAX_ROWS));
      const path = `/api/public/liquidations/daily?${query.toString()}`;
      const answer = await fetchJson(path);
      /* A body without the answer's fields is not an answer. Read leniently, a renamed field or a stub that says 200
       * would become zeros, and zeros here read as "nothing was liquidated". */
      const d: Rec = isRec(answer) ? answer : {};
      const totals: Rec = isRec(d.totals) ? d.totals : {};
      const whole =
        Array.isArray(d.dates_covered) &&
        Array.isArray(d.by_date) &&
        Array.isArray(d.rows) &&
        typeof d.rows_matched === "number" &&
        ["long_liquidations_usd", "short_liquidations_usd", "total_liquidations_usd", "events"].every((k) => typeof totals[k] === "number");
      if (!whole) throw new Error(`${path} answered without the fields of a daily liquidation answer`);
      const num = (v: unknown): number => {
        const n = Number(v);
        return Number.isFinite(n) ? n : 0;
      };
      const rows = list(d.rows);
      const matched = num(d.rows_matched);
      const truncated = matched > rows.length;
      const baseNote = "Recorded from the counted venues' public liquidation feeds (the venue list and each feed's status: get_coverage); totals are a floor: a feed carries what its venue publishes (Binance at most one print per second per symbol) and a feed that drops misses prints until it reconnects. Live 24h view: " + PUBLIC_URL + "/liquidations";
      /* 1.1.19: the route matches a name exactly and the record holds a row only where a liquidation was recorded, so
       * zeros for a symbol have two readings the answer cannot tell apart: a contract with no recorded liquidation on
       * these days, and a name the record does not hold. The note says both before a reader takes one for granted. */
      const noRow = wantSymbol && matched === 0
        ? `No row of ${wantSymbol} is on file for these days. Either no liquidation of it was recorded on them, or the record holds no contract of that name: names are the venues' contract names, like BTCUSDT, so check the spelling. `
        : "";
      return ok({
        summary: {
          window_days: wantDays,
          dates_covered: list(d.dates_covered),
          totals: {
            long_liquidations_usd: num(totals.long_liquidations_usd),
            short_liquidations_usd: num(totals.short_liquidations_usd),
            total_liquidations_usd: num(totals.total_liquidations_usd),
            events: num(totals.events),
            rows_matched: matched,
          },
          by_date: list(d.by_date),
        },
        rows,
        rows_total: matched,
        rows_returned: rows.length,
        rows_matched: matched,
        truncated,
        note: truncated
          ? `rows is capped at ${rows.length} of ${matched} matching rows (largest first). Use summary.totals and summary.by_date for complete figures, or pass a symbol filter or limit up to 400. ` + baseNote
          : noRow + baseNote,
        source: `${PUBLIC_URL}/liquidations`,
        provenance: provenanceFor(d, path, "/liquidations"),
        ...(truncated ? { trimmed: [{ field: "rows", returned: rows.length, total: matched, more: "pass symbol, or limit up to 400" }] } : {}),
      });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_etf_flows",
  {
    title: "US spot Bitcoin, Ethereum, Solana and XRP ETF daily flows",
    description:
      "Call this when the user asks about Bitcoin, Ethereum, Solana or XRP spot ETF flows: daily net inflows or outflows, cumulative flow since launch, or total net assets of the US spot ETFs (IBIT, FBTC, ETHA, XRPC and the rest). Returns one row per finalized US trading day and asset with net inflow, total net assets, cumulative inflow since launch and value traded, all in USD. The series on file begins 2025-05-20 for BTC and ETH, 2025-10-28 for SOL and 2026-09-08 for XRP (series_since); this tool reads the free dataset, which serves the newest 366 days of it. provenance.recorded_since is the day ByKaranteli's own daily recording of the asset began, and rows older than it are a backfill. calendar_years gives the net flow of each calendar year on file per asset, from the whole record and not only the 366 day window, with the year in progress and the year a series begins in flagged.",
    inputSchema: {
      asset: z.enum(["BTC", "ETH", "SOL", "XRP"]).optional().describe("Filter to one asset (BTC, ETH, SOL or XRP). Omit for all."),
      days: z.number().int().min(1).max(400).optional().describe("How many most recent trading days to return (default 10)."),
    },
    annotations: READ_ONLY,
  },
  async ({ asset, days }: { asset?: "BTC" | "ETH" | "SOL" | "XRP"; days?: number }) => {
    try {
      const d = (await fetchJson("/api/v1/public/datasets/etf-flows.json")) as {
        rows?: Array<Record<string, unknown>>;
        meta?: unknown;
      };
      const rows = Array.isArray(d.rows) ? d.rows : [];
      const filtered = rows.filter((r) => !asset || String(r.asset) === asset);
      /* Window by DATE like get_liquidations (audit D14-03): the old row-count
       * slice could cut one asset's day in half and reported no totals and no
       * truncation flag, so partial sums read as full ones. */
      const wantDays = days ?? 10;
      const dates = [...new Set(filtered.map((r) => String(r.date)))].sort().reverse().slice(0, wantDays);
      const dateSet = new Set(dates);
      const windowed = filtered.filter((r) => dateSet.has(String(r.date)));
      const totals: Record<string, number> = {};
      for (const r of windowed) {
        const a = String(r.asset);
        totals[a] = (totals[a] ?? 0) + (Number(r.net_inflow_usd) || 0);
      }
      /* 1.1.19: api_path is the request made (the file takes no asset), the chart is the asked asset's. The file's own
       * time, the first day of its 366 day window and the two days of each asset are passed on when it states them; the
       * moment of the call is not offered as the file's time. */
      const fileProvenance = provenanceFor(d, "/api/v1/public/datasets/etf-flows.json", "/etf", asset);
      const meta: Rec = isRec(d.meta) ? d.meta : {};
      const windowSince = typeof meta.history_since === "string" ? meta.history_since : undefined;
      /* The two days of each asset, when the file states them: where its series begins (its first row) and the day
       * ByKaranteli's own daily recording of it began. The assets entered the record on different days, and an asset's
       * first capture filed the source's history as well, so neither the file's own recorded_since nor an asset's first
       * row dates the recording of an asset that came later: XRP's first row is of 8 Sep 2026 and its recording began on
       * 5 Oct 2026, while the file's began on 30 Jul 2026. A call for one asset states that asset's two days; a call for
       * all of them states the file's and passes both maps on. */
      const dayOf = (v: unknown): string | undefined => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : undefined);
      const dayMap = (v: unknown): Record<string, string> =>
        Object.fromEntries(Object.entries(isRec(v) ? v : {}).map(([a, d]) => [a, dayOf(d)]).filter(([, d]) => d !== undefined)) as Record<string, string>;
      const seriesDays = dayMap(meta.series_since_by_asset);
      const recordedDays = dayMap(meta.recorded_since_by_asset);
      const fileRecordedDay = fileProvenance.recorded_since?.slice(0, 10);
      const assetRecorded = asset ? recordedDays[asset] : undefined;
      const provenance = assetRecorded !== undefined ? { ...fileProvenance, recorded_since: assetRecorded } : fileProvenance;
      /* A row older than the day the recording of ITS asset began is a backfilled one (the file's day where the file
       * names none for the asset). */
      const backfilled = windowed.some((r) => {
        const day = recordedDays[String(r.asset)] ?? fileRecordedDay;
        return day !== undefined && typeof r.date === "string" && r.date < day;
      });
      const seriesSince = asset ? seriesDays[asset] : Object.keys(seriesDays).length > 0 ? seriesDays : undefined;
      /* 1.1.21: the net flow of each calendar year, when the file states it. The file serves the newest 366 days, so from
       * 3 January 2027 the rows a call can reach no longer add up to the whole of 2026; the years therefore come from the
       * file's meta, which counts them from the whole record. A year that is not well formed is dropped, and so is an
       * asset left with none; a file that states no year leaves the answer as it was. */
      const yearsOf = (v: unknown): Rec[] =>
        (Array.isArray(v) ? v : []).flatMap((y: unknown) => {
          if (!isRec(y)) return [];
          const firstDay = dayOf(y.first_day);
          const lastDay = dayOf(y.last_day);
          if (!Number.isInteger(y.year) || firstDay === undefined || lastDay === undefined) return [];
          if (!Number.isFinite(y.sessions) || !Number.isFinite(y.net_inflow_usd)) return [];
          if (typeof y.in_progress !== "boolean" || typeof y.from_series_start !== "boolean") return [];
          return [{
            year: y.year,
            first_day: firstDay,
            last_day: lastDay,
            sessions: y.sessions,
            net_inflow_usd: y.net_inflow_usd,
            in_progress: y.in_progress,
            from_series_start: y.from_series_start,
          }];
        });
      const yearsByAsset: Record<string, Rec[]> = Object.fromEntries(
        Object.entries(isRec(meta.calendar_years_by_asset) ? meta.calendar_years_by_asset : {})
          .map(([a, v]): [string, Rec[]] => [a, yearsOf(v)])
          .filter(([, years]) => years.length > 0),
      );
      const calendarYears = asset ? yearsByAsset[asset] : Object.keys(yearsByAsset).length > 0 ? yearsByAsset : undefined;
      return ok({
        rows: windowed,
        window_days: dates.length,
        ...(windowSince !== undefined ? { window_since: windowSince } : {}),
        ...(seriesSince !== undefined ? { series_since: seriesSince } : {}),
        ...(!asset && Object.keys(recordedDays).length > 0 ? { recorded_since_by_asset: recordedDays } : {}),
        ...(calendarYears !== undefined ? { calendar_years: calendarYears } : {}),
        window_net_inflow_usd: totals,
        truncated: dates.length < new Set(filtered.map((r) => String(r.date))).size,
        note: "Finalized US trading days only; a positive net_inflow_usd means the funds bought more of the asset than they sold that day. window_net_inflow_usd sums the returned window per asset."
          + (backfilled ? " Rows dated before the day ByKaranteli's own daily recording of their asset began (provenance.recorded_since for one asset, recorded_since_by_asset for several) are a backfill: they were filed from the source's history, not recorded day by day." : "")
          + (calendarYears !== undefined ? " calendar_years is the net flow of each calendar year on file, from the whole record and not from the returned window: the sum of the finalized daily net flows of the year's US trading days (first_day to last_day). in_progress marks a year that can still gain a finalized day: its total then runs through last_day and is not final; from_series_start marks the year the asset's series begins in, which is counted from first_day." : ""),
        ...(provenance.generated_at !== null ? { generatedAt: provenance.generated_at } : {}),
        source: `${PUBLIC_URL}/etf`,
        provenance,
      });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_funding_heatmap",
  {
    title: "Funding rates across the ~30 most traded Binance perps",
    description:
      "Call this when the user asks for the full current funding table across the ~30 most traded Binance perps (28-30 rows; contracts without a live funding print are skipped), or the funding rate of one specific coin. For a pre-ranked top-10 of the most extreme funding rates, use get_top_movers instead. Returns per-symbol funding rate (per settlement interval), 24h open interest change and 24h price change for the most traded Binance USDT-M perpetuals. Positive funding means longs pay shorts.",
    inputSchema: {
      symbol: z
        .string()
        .optional()
        .describe("Optional. Filter to one symbol, e.g. BTCUSDT or just BTC. Omit to get all 30 rows."),
    },
    annotations: READ_ONLY,
  },
  async ({ symbol }) => {
    try {
      const d = (await fetchJson("/api/public/heatmap")) as {
        generatedAt: string;
        rows: Array<{ symbol: string }>;
      };
      if (symbol) {
        const want = normalizeSymbol(symbol);
        const row = d.rows.find((r) => r.symbol === want);
        if (!row) {
          return ok({
            generatedAt: d.generatedAt,
            note: `${want} is not in the heatmap set. Tracked symbols: ${d.rows.map((r) => r.symbol).join(", ")}`,
          });
        }
        return ok({ generatedAt: d.generatedAt, row, source: `${PUBLIC_URL}/heatmap`, provenance: provenanceFor(d, "/api/public/heatmap", undefined, want) });
      }
      return ok({ ...d, source: `${PUBLIC_URL}/heatmap`, provenance: provenanceFor(d, "/api/public/heatmap") });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_funding_arbitrage",
  {
    title: "Cross-exchange funding arbitrage opportunities",
    description:
      "Call this when the user asks about funding arbitrage, funding rate differences between exchanges, or delta-neutral carry trades. Compares funding across every venue on the board, from Binance, OKX and Bybit to Hyperliquid, dYdX and the smaller perp venues fed by the venue snapshot, for 12 major perps and returns the best long/short venue per symbol with gross and net annualized APR (net of taker fees and weekly rebalance cost). Each row lists its first 5 venue legs; pass symbol for every leg of one perp. Pass detail \"compact\" for a shorter page or \"full\" for the whole answer.",
    inputSchema: {
      symbol: z.string().optional().describe("Optional. One perp, e.g. BTCUSDT or BTC: its row with every venue leg."),
      detail: DETAIL,
    },
    annotations: READ_ONLY,
  },
  async ({ symbol, detail }: { symbol?: string; detail?: Detail }) => {
    try {
      const d = (await fetchJson("/api/public/funding-arb")) as Record<string, unknown>;
      /* 1.1.19: the route has no symbol of its own, so the filtered call names it for the chart link. */
      const want = symbol ? normalizeSymbol(symbol) : undefined;
      const full = { ...d, source: `${PUBLIC_URL}/funding-arb`, provenance: provenanceFor(d, "/api/public/funding-arb", undefined, want) };
      const rows = list(d.rows).filter(isRec);
      if (want) {
        /* A filtered call keeps every leg of that perp at every detail level. */
        const row = rows.find((r) => r.symbol === want);
        if (!row) return ok({ generatedAt: d.generatedAt, note: `${want} is not on the funding arbitrage board. Symbols: ${rows.map((r) => String(r.symbol)).join(", ")}` });
        return okDetail("get_funding_arbitrage", detail, { ...full, rows: [row] });
      }
      if (wantsFull(detail)) return ok(full);
      const LEGS = wantsCompact(detail) ? 3 : 5;
      return okDetail("get_funding_arbitrage", detail, trimmedAnswer(full, (rec, t) => {
        let kept = 0;
        let total = 0;
        rec.rows = rows.map((r) => {
          const legs = list(r.exchanges);
          total += legs.length;
          kept += Math.min(legs.length, LEGS);
          return legs.length > LEGS ? { ...r, exchanges: legs.slice(0, LEGS) } : r;
        });
        t.note("rows[].exchanges", kept, total, "pass symbol for every venue leg of one perp");
      }));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_pressure_scores",
  {
    title: "Derivatives pressure scores (funding + OI + basis composite)",
    description:
      "Call this when the user asks which coins are crowded or over-leveraged, or asks for the pressure/derivatives-stress score of specific coins. For a quick top-10 ranking of the highest-stress coins right now, use get_top_movers instead. Each symbol gets a 0-100 composite score built from funding rate, 1h/4h/24h open interest deltas and basis, with a LONG/SHORT/NEUTRAL direction and a plain-language regime label.",
    inputSchema: {
      symbol: z
        .string()
        .optional()
        .describe("Optional. Return only this symbol, e.g. BTCUSDT or BTC."),
      limit: z.coerce
        .number()
        .int()
        .min(1)
        .max(50)
        .optional()
        .describe("Optional. Max rows to return when no symbol filter is set (default 20, sorted by score)."),
    },
    annotations: READ_ONLY,
  },
  async ({ symbol, limit }) => {
    try {
      const d = (await fetchJson("/api/public/pressure")) as {
        generatedAt: string;
        items: Array<Record<string, unknown> & { symbol: string }>;
      };
      const slim = (it: Record<string, unknown>) => ({
        symbol: it.symbol,
        score: it.score,
        direction: it.direction,
        regimeLabel: it.regimeLabel,
        components: it.components,
        explainer: it.explainer,
        /* BYK Data Layer reference (rc6 section 14): the sealed record of the same computation,
         * so an assistant can cite the on-chain proof of the score it quotes. */
        ...(it.byk_proof !== undefined ? { byk_proof: it.byk_proof } : {}),
      });
      if (symbol) {
        const want = normalizeSymbol(symbol);
        const item = d.items.find((i) => i.symbol === want);
        if (!item) {
          return ok({
            generatedAt: d.generatedAt,
            note: `${want} is not in the tracked pressure universe right now.`,
          });
        }
        return ok({ generatedAt: d.generatedAt, item: slim(item), source: `${PUBLIC_URL}/pressure`, provenance: provenanceFor(d, "/api/public/pressure") });
      }
      return ok({
        generatedAt: d.generatedAt,
        items: d.items.slice(0, limit ?? 20).map(slim),
        totalTracked: d.items.length,
        source: `${PUBLIC_URL}/pressure`,
        provenance: provenanceFor(d, "/api/public/pressure"),
      });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_top_movers",
  {
    title: "Top movers: OI spikes, extreme funding, widest basis, highest stress",
    description:
      "Call this when the user asks what is moving in crypto derivatives right now, which coins have the biggest open interest changes, the most extreme funding, the widest basis, or the highest derivatives stress. Returns four top-10 lists in one call.",
    inputSchema: {},
    annotations: READ_ONLY,
  },
  async () => {
    try {
      const d = (await fetchJson("/api/public/top-movers")) as Record<string, unknown>;
      return ok({ ...d, source: `${PUBLIC_URL}/top-movers`, provenance: provenanceFor(d, "/api/public/top-movers") });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_cot_positioning",
  {
    title: "CME futures positioning (CFTC COT reports, BTC + ETH)",
    description:
      "Call this when the user asks how hedge funds or institutions are positioned in Bitcoin or Ethereum, or about the CFTC Commitments of Traders report. Returns the newest report's net positions in contracts, week-over-week changes, open interest and notable extremes/streaks, from official CFTC data. A report is dated by the day its positions were counted (report_date). The CFTC's data carried one report a week until the report of 8 December 2026 and carries two a week since the report of 14 December 2026: hedge_funds_wow and institutions_wow compare the newest report with the one dated six to eight days earlier (week_earlier_report_date) and are null when there is none; the change from the report before, which can be as little as two days earlier, is in hedge_funds_change_since_previous_report and institutions_change_since_previous_report (previous_report_date). Note: a large share of hedge fund shorts is the market-neutral basis trade, so the weekly change carries more signal than the level.",
    inputSchema: {},
    annotations: READ_ONLY,
  },
  async () => {
    try {
      return ok(withProvenance(await fetchJson("/api/public/cot"), "/api/public/cot"));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_options_snapshot",
  {
    title: "Options walls, gamma exposure and DVOL (BTC + ETH)",
    description:
      "Call this when the user asks where the big options bets sit, about call/put walls, gamma exposure (GEX), the zero-gamma level, implied volatility (DVOL) or the IV term structure for Bitcoin or Ethereum, across options venues or on one venue. Daily snapshot of the listed option chains of every options venue we record, summed by default or one venue with venue: the call wall (largest call open interest above spot) and put wall (largest put open interest below spot), the largest bars on the whole axis, top strikes by open interest, put/call ratio, dealer hedging map, ATM IV by expiry (calls and puts interpolated at the money, iv_source names the venue whose quotes price the chain), each venue's open interest (venues_included), and per expiry the open interest by side, the max pain strike (where the open contracts as a group pay out the least at settlement, not a price target) and the one-sigma implied move the ATM IV prices (expiries). DVOL is Deribit's index whatever the venue.",
    inputSchema: {
      venue: z.enum(["all", "deribit", "bybit", "binance", "okx", "delta"]).optional().describe("all (default) sums every options venue; or one venue id: deribit, bybit, binance, okx or delta (Delta Exchange India)."),
    },
    annotations: READ_ONLY,
  },
  async ({ venue }: { venue?: "all" | "deribit" | "bybit" | "binance" | "okx" | "delta" }) => {
    try {
      const path = venue && venue !== "all" ? `/api/public/options?venue=${venue}` : "/api/public/options";
      return ok(withProvenance(await fetchJson(path), path));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_coinbase_premium",
  {
    title: "Coinbase Premium (US demand gauge) + carry yield",
    description:
      "Call this when the user asks whether US investors are buying or selling Bitcoin or Ethereum, about the Coinbase Premium, or what the cash-and-carry basis trade pays. Returns the latest daily premium in percent, 7-day average, same-sign streak, the last 30 days, and annualized quarterly carry yields. History since 2017; positive premium = US buying pressure. The kimchi and Turkey premium daily rows cover the last 7 days; pass days (up to 90) for more. Each of those rows carries fx_basis, the way its price was put into dollars: rows of different bases are not compared with each other, and kimchi.note in the answer has the dates each conversion covers.",
    inputSchema: {
      days: z.coerce.number().int().min(1).max(90).optional().describe("Optional. Days of kimchi and Turkey premium daily rows, newest first (default 7, up to 90)."),
    },
    annotations: READ_ONLY,
  },
  async ({ days }: { days?: number }) => {
    try {
      return ok(compact(await fetchJson("/api/public/premium"), "/api/public/premium", (rec, t) => {
        if (!isRec(rec.kimchi)) return;
        const daily = list(rec.kimchi.daily);
        const keep = newestDates(daily, days ?? 7);
        const kept = daily.filter((r) => isRec(r) && keep.has(String(r.date)));
        t.note("kimchi.daily", kept.length, daily.length, "pass days up to 90");
        rec.kimchi = { ...rec.kimchi, daily: kept };
      }));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_flow_toxicity",
  {
    title: "Order-flow toxicity (VPIN) for BTC, ETH, SOL perps",
    description:
      "Call this when the user asks whether informed or toxic order flow is building, about VPIN, or whether market makers are under pressure in Bitcoin, Ethereum or Solana. Returns the current VPIN (0 = balanced, 1 = fully one-sided), its 90-day percentile, the danger threshold and the 24h average. Elevated readings historically precede volatility; VPIN says nothing about direction.",
    inputSchema: {},
    annotations: READ_ONLY,
  },
  async () => {
    try {
      return ok(withProvenance(await fetchJson("/api/public/flow"), "/api/public/flow"));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_options_flow",
  {
    title: "Options tape: biggest prints and premium flow (BTC + ETH)",
    description:
      "Call this when the user asks what big options players are buying, about block trades, or whether call or put premium dominates today. Returns 24h call vs put premium bought (net of the sold legs of the same multi-leg block or combo, so a spread counts its net premium), the block-trade share, the multi-leg structure count, and the largest prints of the last 48 hours with strikes, premium, IV, structure id and venue (Deribit or OKX). Updated every 15 minutes. Pass detail \"compact\" for a shorter page or \"full\" for the whole answer.",
    inputSchema: { detail: DETAIL },
    annotations: READ_ONLY,
  },
  async ({ detail }: { detail?: Detail }) => {
    try {
      const path = "/api/public/options-flow";
      const data = await fetchJson(path);
      if (!wantsCompact(detail)) return ok(withProvenance(data, path));
      /* compact: the first 8 of each per-asset list (the route orders them largest first), the 48h top prints whole. */
      return okDetail("get_options_flow", detail, compact(data, path, (rec, t) => {
        if (!isRec(rec.assets)) return;
        const assets: Rec = {};
        for (const [asset, value] of Object.entries(rec.assets)) {
          if (!isRec(value)) {
            assets[asset] = value;
            continue;
          }
          const out: Rec = { ...value };
          for (const key of ["by_expiry", "by_strike", "by_venue", "structures"]) out[key] = t.head(value[key], 8, `assets.${asset}.${key}`, "omit detail for the default page");
          assets[asset] = out;
        }
        rec.assets = assets;
      }));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_slippage",
  {
    title: "Live execution cost: what a market order really costs",
    description:
      "Call this when the user asks how much slippage a trade of a given size would face, how thick the books are, or which major perp market is thinnest right now. Returns live cost ladders in basis points for $10K to $5M market orders across 8 major perpetuals, both sides, from the full visible order book. Excludes fees; null = the book cannot absorb that size.",
    inputSchema: {},
    annotations: READ_ONLY,
  },
  async () => {
    try {
      return ok(withProvenance(await fetchJson("/api/public/slippage"), "/api/public/slippage"));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_fomc_impact",
  {
    title: "Measured FOMC impact on Bitcoin",
    description:
      "Call this when the user asks what Bitcoin does on Fed days, how FOMC statements move crypto, or when the next FOMC meeting is. Returns per-statement 5/30/60-minute BTC reactions measured from a minute-resolution record, the average move versus a normal half hour, the up/down split (near a coin flip), and the next meeting date. Description, not prediction.",
    inputSchema: {},
    annotations: READ_ONLY,
  },
  async () => {
    try {
      return ok(withProvenance(await fetchJson("/api/public/events"), "/api/public/events"));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_liquidation_cascades",
  {
    title: "Auto-detected liquidation cascades (forensic case file)",
    description:
      "Call this when the user asks what caused a recent crash or flush, about liquidation cascades, or who got liquidated. Returns auto-detected cascade incidents: when, total notional flushed, long/short split, which coins led, and BTC's move during the window. Totals are an honestly-labeled lower bound from a real liquidation tape.",
    inputSchema: {},
    annotations: READ_ONLY,
  },
  async () => {
    try {
      return ok(withProvenance(await fetchJson("/api/public/incidents"), "/api/public/incidents"));
    } catch (err) {
      return fail(err);
    }
  },
);

/* The monthly report (1.1.11, bykaranteli.com pending 2.156, 23 Nov 2026): the JSON twin of /reports and
 * /reports/<year-month>. The month is checked here so a bad value reaches no route; the hosted bridge carries the same
 * tool in web/src/lib/mcp-extra-tools.ts and mcp-extra-tools.test.ts holds the two equal. */
const MONTHLY_REPORT_MONTH = /^(?:\d{4}-(?:0[1-9]|1[0-2])|latest)$/;
server.registerTool(
  "get_monthly_report",
  {
    title: "Monthly report: one finished month of crypto derivatives (liquidations, cascades, ETF flows, market state)",
    description:
      "Call this when the user asks what happened in crypto derivatives last month or in a given month, wants a month's liquidation total with its long and short split, the heaviest day or the largest single liquidation of a month, the month's market-wide liquidation cascades, the month's US spot Bitcoin and Ether ETF net flows, the Coinbase premium over a month, or how BTC price, open interest and implied volatility moved over a month, or wants a monthly figure to quote with its source. Returns the report of one finished calendar month in whole US dollars over UTC days: liquidations by day with the long and short split, the largest coins, every cascade, the ETF sessions, the premium by day, BTC price, open interest and the volatility index, new perpetual listings, the coverage the totals stand on (venues counted all month, venues that joined, days coverage widened), a highest or lowest label only among months on the same coverage, the desk's dated note when there is one, and links to the page, its Markdown and its PDF. Liquidation totals are a floor: what our own recorders saw on the counted venues, not a market total. Pass month as YYYY-MM or latest; without month, the list of months that have a report, newest first, each with its headline figures. A month's report appears about half an hour after midnight UTC on the first of the next month and its tables stay live afterwards (tables_moved_at says when one last changed); a month without a report (the month in progress, or one before the record) answers 404 no_report with the months that have one.",
    inputSchema: {
      month: z.string().max(7).optional().describe("string, optional month: YYYY-MM (e.g. 2026-10) or latest; omit it for the list of months"),
    },
    annotations: READ_ONLY,
  },
  async ({ month }: { month?: string }) => {
    const m = typeof month === "string" ? month.trim().toLowerCase() : "";
    if (m && !MONTHLY_REPORT_MONTH.test(m)) return fail(new InputError("month is YYYY-MM (e.g. 2026-10) or latest."));
    const path = `/api/public/monthly-report${m ? `?month=${m}` : ""}`;
    try {
      return ok(withProvenance(await fetchJson(path), path));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_liquidation_leaderboard",
  {
    title: "Largest single liquidations and a 30-day session heatmap (counted venue feeds)",
    description:
      "Call this when the user asks for the biggest liquidation today or this week, who got liquidated for the most, the largest single liquidation print, or when in the day or week liquidations cluster (Asia, Europe or US hours, weekday by UTC hour). Returns the largest single liquidation prints of the last 24h, 7d or 30d (rank, symbol, venue, side where SELL means a long was liquidated, price, quantity, notional, millisecond time) recorded from the counted venues' public feeds, plus a 30-day weekday by UTC hour heatmap with hour, weekday and session totals. A floor by construction: each venue's feed carries what the venue publishes (Binance at most one print per second per symbol); the counted venue list and each feed's status come from get_coverage.",
    inputSchema: {
      window: z.enum(["24h", "7d", "30d"]).optional().describe("Ranking window: 24h (default), 7d or 30d."),
      limit: z.number().int().min(1).max(100).optional().describe("Rows to return (default 25, max 100)."),
      days: z.number().int().min(7).max(90).optional().describe("Days folded into the session heatmap: 7, 14, 30, 60 or 90 (default 30; any other value answers 30)."),
    },
    annotations: READ_ONLY,
  },
  async ({ window, limit, days }: { window?: "24h" | "7d" | "30d"; limit?: number; days?: number }) => {
    try {
      const params = new URLSearchParams();
      if (window) params.set("window", window);
      if (limit) params.set("limit", String(limit));
      if (days) params.set("days", String(days));
      const qs = params.toString();
      const path = `/api/public/liquidation-leaderboard${qs ? `?${qs}` : ""}`;
      return ok(withProvenance(await fetchJson(path), path));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_insurance_funds",
  {
    title: "Exchange insurance funds: size, 24h and 7d change, fund against open interest, daily history",
    description:
      "Call this when the user asks how big an exchange's insurance fund is, whether a fund is shrinking or was used after a crash, how much exchanges hold to absorb bankrupt liquidations, or how a fund compares with the venue's open interest. Returns the latest hourly reading per covered venue (every exchange the insurance fund board lists): the fund in USD (OKX's own published total, the sum of priced pools elsewhere), per asset, 24h and 7d change, the fund as a percent of the venue's perpetual open interest on the coins ByKaranteli tracks, and daily closes per venue. Set pools to include every pool row (the contracts it covers, asset, balance, USD). A fund is a balance the venue reports, not an audit of its reserves.",
    inputSchema: {
      venue: z.enum(["binance", "bybit", "okx", "gate"]).optional().describe("One venue; omit for every covered venue."),
      history_days: z.number().int().min(1).max(366).optional().describe("Days of daily closes (default 30, max 366)."),
      pools: z.boolean().optional().describe("Include every pool row (large for Binance and Bybit). Default false."),
    },
    annotations: READ_ONLY,
  },
  async ({ venue, history_days, pools }: { venue?: "binance" | "bybit" | "okx" | "gate"; history_days?: number; pools?: boolean }) => {
    try {
      const params = new URLSearchParams();
      if (venue) params.set("venue", venue);
      params.set("days", String(history_days ?? 30));
      if (!pools) params.set("pools", "0");
      const path = `/api/public/insurance-funds?${params.toString()}`;
      return ok(withProvenance(await fetchJson(path), path));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_tokenized_stocks",
  {
    title: "Tokenized stocks onchain: supply, premium to the real share, DEX pools and exchange pairs",
    description:
      "Call this when the user asks about tokenized stocks or stock tokens (xStocks, Ondo, Robinhood stock tokens, Coinbase tokenized stocks on Base, Binance bStocks, Backpack, Gate gStocks, Reality, Superstate, Figure, Dinari dShares, Securitize): how much of a stock exists onchain, which issuer or chain holds the most, whether a wrapper trades above or below the real share, which DEX pools or exchanges trade it. Returns the board ByKaranteli refreshes every 10 minutes: per underlying the reference share price and its session, each wrapper (issuer, chain, price, premium_pct against a fresh reference, DEX liquidity and 24h volume from admitted pools, supply in shares and dollars, holders, status), tokenized spot pairs on the exchanges the board lists, the perpetual futures cross, and totals (supply by issuer and chain, DEX volume, median premium). Each wrapper's price_source names the price that valued its supply dollars (reference: the share's reference price; issuer_oracle: the issuer's own price for the token; wrapper: its own pool or exchange price; null: no dollars), and totals.priced_by counts the counted wrappers per level, unpriced included. Each wrapper also carries pool_fee_pct (the swap fee in percent of the pool that carries its premium, null when not on file) and premium_beyond_fee_pct (the part of its premium beyond that fee, 0 inside it): a gap inside a pool's own fee cannot be traded. On an exchange pair, price is the exchange's own quote and unit says of what (token: one wrapper token; share: one share), while premium_pct is per share either way; premium_pct is null, with the price kept, on a pair whose last price has stood still for an hour or more, on three readings or more without a rise in its 24 hour volume (unless the share's market is known to be closed), and on a pair whose quote reads as the share's price only in the other unit than its listing is filed under (unit is absent there). Wrappers come from issuer sources only, never from a name search. Without arguments the answer is a first page: the 10 stocks with the largest supply, the first 3 wrappers and 3 exchange pairs of each, a short note and the newest Sunday of the weekend series; every cut is named in trimmed. Pass underlying for every wrapper and pair of one stock, or top (up to 30) for more stocks. Pass view \"premium\" for two short lists instead of the board: above and below, the wrappers that stand furthest above and below the real share, ranked by premium_beyond_fee_pct, so a wrapper inside its pool's own fee is on neither list; exchange pairs are not in this ranking, and while the stock market is closed no premium is measured: both lists are empty and premium_state is \"closed\". Pass detail \"compact\" for a shorter page. detail \"full\" is the route's own answer with its whole note, every Sunday on file and every list whole: pass it with underlying or a small top (default 5 there), because a long board goes over the 100,000 character ceiling.",
    inputSchema: {
      view: z.enum(["board", "premium"]).optional().describe("Optional. board (default): the board, stock by stock. premium: two short lists, the wrappers furthest above and furthest below the real share, ranked by the part of the premium beyond the pool's own fee."),
      underlying: z.string().regex(/^[A-Za-z0-9.]{1,16}$/).optional().describe("Stock ticker, e.g. TSLA; omit for the whole board."),
      /* Issuer ids mirror TOKENIZED_ISSUER_IDS in web/src/lib/tokenized-equities/meta.ts (the hosted tool reads that list
       directly; the package cannot import the web app, so a new issuer there needs a line here in the next release). */
      issuer: z
        .enum(["xstocks", "robinhood", "coinbase", "bstocks", "ondo", "backpack", "gstocks", "reality", "superstate", "figure", "dinari", "securitize"])
        .optional()
        .describe("One issuer: xstocks, robinhood, coinbase, bstocks, ondo, backpack, gstocks, reality, superstate, figure, dinari or securitize; omit for every issuer."),
      chain: z.string().regex(/^[a-z]{2,12}$/).optional().describe("One chain, e.g. solana, base, bnb, robinhood, ethereum, ton, all (xStocks circulating) or cex (exchange pairs)."),
      top: z.number().int().min(1).max(30).optional().describe("Board view: stocks by supply (default 10, max 30). Premium view: rows per list (default 10, max 30)."),
      detail: DETAIL,
    },
    annotations: READ_ONLY,
  },
  async ({ view, underlying, issuer, chain, top, detail }: { view?: "board" | "premium"; underlying?: string; issuer?: string; chain?: string; top?: number; detail?: Detail }) => {
    try {
      const premium = view === "premium";
      const params = new URLSearchParams();
      if (premium) {
        params.set("view", "premium");
        params.set("top", String(top ?? (wantsCompact(detail) ? 5 : 10)));
      }
      if (underlying) params.set("underlying", underlying.toUpperCase());
      if (issuer) params.set("issuer", issuer);
      if (chain) params.set("chain", chain);
      /* 0.35.0: 10 rows by default (20 full rows were 113k characters). 1.1.19: at most 30, and 5 for the whole answer of
       * a board: 40 rows were 107,977 characters and detail "full" without underlying 881,983 (27 Dec 2026), both over the
       * ceiling, so the caller read nothing but the ceiling note. */
      if (!premium) params.set("top", String(top ?? (wantsCompact(detail) ? 6 : wantsFull(detail) && !underlying ? 5 : 10)));
      const path = `/api/public/tokenized-stocks?${params.toString()}`;
      const data = await fetchJson(path);
      if (premium) {
        /* A site that does not know the view ignores the parameter and answers with the board. That is not the
         * ranking asked for, and passing it on would hand the caller a board (or the ceiling note) under the name of
         * two lists: the answer has to say which view it is. */
        if (!isRec(data) || data.view !== "premium" || !Array.isArray(data.above) || !Array.isArray(data.below)) {
          throw new Error(`${path} answered without the fields of the premium view`);
        }
        /* The route cuts the two lists itself; counts holds their length before the cut. */
        return okDetail("get_tokenized_stocks", detail, compact(data, path, (rec, t) => {
          const counts: Rec = isRec(rec.counts) ? rec.counts : {};
          for (const side of ["above", "below"] as const) {
            if (typeof counts[side] === "number") t.note(side, list(rec[side]).length, counts[side], "top up to 30");
          }
        }));
      }
      if (wantsFull(detail)) return ok(withProvenance(data, path));
      const N = wantsCompact(detail) ? 2 : 3;
      return okDetail("get_tokenized_stocks", detail, compact(data, path, (rec, t) => {
        if (!underlying) {
          const kept = { wrappers: 0, cex: 0 };
          const total = { wrappers: 0, cex: 0 };
          rec.rows = list(rec.rows).map((r) => {
            if (!isRec(r)) return r;
            const out: Rec = { ...r };
            for (const key of ["wrappers", "cex"] as const) {
              const items = list(r[key]);
              total[key] += items.length;
              kept[key] += Math.min(items.length, N);
              if (items.length > N) out[key] = items.slice(0, N);
            }
            return out;
          });
          t.note("rows[].wrappers", kept.wrappers, total.wrappers, "pass underlying for every wrapper of one stock");
          t.note("rows[].cex", kept.cex, total.cex, "pass underlying for every exchange pair of one stock");
        }
        /* 1.1.19: 20,313 of the 43,686 characters of the default answer did not depend on top (27 Dec 2026): the route's
         * note (10,131, longer with every release) and eight Sundays of the weekend series (5,940) among them. The route's
         * short note stands in for the long one, and the newest Sunday for the series; both cuts are named. A route
         * without note_short (an older site) keeps its long note. */
        const short = rec.note_short;
        if (typeof short === "string" && short && typeof rec.note === "string" && short.length < rec.note.length) {
          t.note("note", short.length, rec.note.length, 'characters; detail "full" with underlying returns the route\'s whole note');
          rec.note = short;
        }
        delete rec.note_short;
        if (isRec(rec.weekend) && Array.isArray(rec.weekend.sundays)) {
          /* One entry per Sunday and issuer; the newest day is read from the entries, not from their order. */
          const sundays: unknown[] = rec.weekend.sundays;
          const dayOf = (e: unknown): string => (isRec(e) && typeof e.sunday === "string" ? e.sunday : "");
          const newest = sundays.map(dayOf).reduce((a, b) => (b > a ? b : a), "");
          if (newest) {
            const kept = sundays.filter((e) => dayOf(e) === newest);
            t.note("weekend.sundays", kept.length, sundays.length, 'detail "full" with underlying returns every Sunday on file');
            rec.weekend = { ...rec.weekend, sundays: kept };
          }
        }
      }, "rows"));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_open_interest",
  {
    title: "Intraday open interest and leverage regimes (10 major perps)",
    description:
      "Call this when the user asks whether leverage is entering or leaving the market, about open interest changes, or whether longs or shorts are building in a major coin. Returns 5-minute-resolution OI with 24h OI and price deltas and a four-regime read per symbol: longs building, shorts building, long squeeze, short squeeze, or quiet.",
    inputSchema: {},
    annotations: READ_ONLY,
  },
  async () => {
    try {
      return ok(withProvenance(await fetchJson("/api/public/oi"), "/api/public/oi"));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_psi_charge",
  {
    title: "PsiCharge liquidity state (proprietary model, outcomes published)",
    description:
      "Call this when the user asks about the market's hidden liquidity state, PsiCharge, or whether parked money is deploying or stress is unwinding. Returns the current Psi score (0-100), state (superposition = charge building, collapse = low-stress discharge, purge = high-stress discharge and historically the most consistent risk-off state, ground = ordinary), stress locality, recent alarms and the year-split measured scorecard. Inputs are proprietary; outcomes are always published. Not a trade signal, not a crash predictor.",
    inputSchema: {},
    annotations: READ_ONLY,
  },
  async () => {
    try {
      return ok(withProvenance(await fetchJson("/api/public/charge"), "/api/public/charge"));
    } catch (err) {
      return fail(err);
    }
  },
);
server.registerTool(
  "get_altseason",
  {
    title: "Altcoin Season Index (live + recorded history)",
    description:
      "Call this when the user asks whether it is altseason, how altcoins are doing against Bitcoin, or about market rotation. Returns the live Altcoin Season Index (share of the top 50 Binance perpetual altcoins beating BTC over the trailing 90 days; >=75 altseason, <=25 bitcoin season), the strongest and weakest large alts, and the recorded daily history (never reconstructed).",
    inputSchema: {},
    annotations: READ_ONLY,
  },
  async () => {
    try {
      return ok(withProvenance(await fetchJson("/api/public/altseason"), "/api/public/altseason"));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_quantum_exposure",
  {
    title: "Quantum-exposed Bitcoin (daily first-party measurement)",
    description:
      "Call this when the user asks how much Bitcoin is vulnerable to a quantum computer, about quantum-exposed supply, P2PK coins or Satoshi-era exposure, or whether old exposed coins moved. Returns the latest daily measurement from ByKaranteli's own Bitcoin Core node: exposed BTC and its share of held value and UTXO count, composition by script family, dormancy cohorts, the dormant-P2PK watch set, and provenance hashes (base_height, base_hash, txoutset_hash) so any figure can be re-verified against any node. What left the watch set is read from the record: movement_since_recording (the outputs and BTC spent since recording began, and in the last seven calendar days), movement_days (one row per snapshot day with a spend) and latest.movement_events (the outputs spent in the newest snapshot only, empty again the day after). Without limit the first 10 of those events in block order; pass limit (up to 50) for more. A spent output is a fact of the chain: the answer names no owner, no reason and no sale, and a spend is not evidence of a quantum attack.",
    inputSchema: {
      limit: z.coerce.number().int().min(1).max(50).optional().describe("Optional. Spent outputs of the newest snapshot (latest.movement_events) to return, in block order (default 10, up to 50)."),
    },
    annotations: READ_ONLY,
  },
  async ({ limit }: { limit?: number }) => {
    try {
      /* 1.1.14: an event carries its outpoint, the spending transaction and the alert sentence, 732 characters. The
       * 99 spent outputs of the snapshot of 6 Dec 2026 made an answer of 88,000 characters, and 115 would have left
       * nothing but the ceiling note on a tool that had no parameter to narrow it. The days and the totals are whole
       * in every answer. The limit stops at 50: 100 events were 89,000 characters on that day, and the daily series
       * adds a row of 110 characters every day; movement_days counts what a page leaves out. */
      return ok(compact(await fetchJson("/api/public/quantum"), "/api/public/quantum", (rec, t) => {
        if (!isRec(rec.latest)) return;
        rec.latest = { ...rec.latest, movement_events: t.head(rec.latest.movement_events, limit ?? 10, "latest.movement_events", "pass limit up to 50; movement_days counts every spent output of a day") };
      }));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_metric_context",
  {
    title: "Historical context for any recorded metric (conditional distribution)",
    description:
      "Call this when the user asks whether a metric's current reading is high or low, or what happened after similar readings. Buckets today's value against the metric's own recorded daily history and returns the median forward BTC return and up-share per bucket at +1/+3/+7 days, with the all-days base rate alongside. Honesty rules: buckets under 30 days are suppressed, and most metrics do NOT separate from the base rate; the interpretation says so plainly. A series whose reading changed is counted again from that day: until it holds 60 counted days the answer is INSUFFICIENT_HISTORY with series_since, the day the count began. History, not a forecast. Metrics include coinbase_premium_pct, kraken_btc_premium_pct, dvol_btc, fear_greed, funding_btc_daily_pct, etf_btc_net_flow_usd, vpin_btc, altseason_index, stablecoin_total_mcap_busd, fred_dff, fred_dgs10, fred_walcl_busd, fred_rrp_busd and the btc_* network series.",
    inputSchema: {
      metric: z
        .string()
        .regex(/^[a-z0-9_]{2,50}$/)
        .describe("Metric key, e.g. coinbase_premium_pct, fear_greed, altseason_index, stablecoin_total_mcap_busd."),
    },
    annotations: READ_ONLY,
  },
  async ({ metric }) => {
    try {
      return ok(withProvenance(await fetchJson(`/api/public/context?metric=${encodeURIComponent(metric)}`), `/api/public/context?metric=${encodeURIComponent(metric)}`));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_theme_indices",
  {
    /* The title's list and the count word are the web's live list (web/src/lib/themes.ts): the web's bridge test
     * reads this title and description back against the text it builds from that list, so a theme that joins or
     * leaves fails there until the two follow. The clause "rotation between ..." is typed by hand on both sides
     * (1.1.14: the quantum theme was retired on 6 Dec 2026 and the membership of a basket is dated). */
    title: "Crypto narrative indices (AI, RWA, DePIN, meme, L1, L2, DeFi)",
    description:
      "Call this when the user asks which crypto narrative or sector is leading, about rotation between AI, RWA, DePIN, memecoins, layer 1, layer 2, or DeFi coins, or for a theme index. Returns seven equal-weight indices rebased to 100 on 2025-01-01 with 1d/7d/30d/90d/YTD returns, vs BTC, today's member lists, the dated basket log (basket_log) and the retired themes (retired); daily points are omitted unless include_points is true.",
    inputSchema: { include_points: z.boolean().optional().describe("boolean, optional: include the daily index points (large)") },
    annotations: READ_ONLY,
  },
  async (args) => {
    try {
      const path = args.include_points === true ? "/api/public/themes" : "/api/public/themes?points=0";
      return ok(withProvenance(await fetchJson(path), path));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_factor_board",
  {
    title: "Factor board: what followed days like today across recorded metrics",
    description:
      "Call this when the user asks which indicators currently sit in an unusual band, whether a metric's current level historically preceded BTC moves, or for a cross-metric conditional overview. Returns every recorded metric in its historical band with the median 7-day BTC move that followed versus the base rate, with an n >= 30 gate; distributions, not forecasts. Without limit the first 40 rows in the board's own order (rows_total counts every row, trimmed names the cut); pass limit up to 400 for the whole board. Pass detail \"compact\" for a shorter page or \"full\" for the whole answer.",
    inputSchema: {
      limit: z.coerce.number().int().min(1).max(400).optional().describe("Optional. Rows to return, 1..400 (default 40)"),
      detail: DETAIL,
    },
    annotations: READ_ONLY,
  },
  async ({ limit, detail }: { limit?: number; detail?: Detail }) => {
    try {
      /* 0.36.1: 79 rows of about 600 characters answered 46,000 characters without arguments; a first page of 40. */
      const n = wantsFull(detail) ? 400 : limit ?? (wantsCompact(detail) ? 15 : 40);
      return okDetail("get_factor_board", detail, compact(await fetchJson("/api/public/factors"), "/api/public/factors", (rec, t) => {
        rec.rows = t.head(rec.rows, n, "rows", "pass limit up to 400");
      }, "rows"));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_borrow_rates",
  {
    title: "Margin borrow rates per venue: the cost of leverage, hourly",
    description:
      "Call this when the user asks what it costs to borrow USDT, USDC, BTC, ETH or a major alt on an exchange, which venue has the cheapest borrow, whether stablecoin borrow cost is spiking, or what a basis trade carries on a venue. Returns the latest annualised rate per venue and asset, 30 days of hourly series for the stablecoins and majors, and the carry table: per coin and venue the two basis trades a borrow rate belongs to, carry_long_spot_pct (the perp's annualised funding minus the venue's USDT borrow rate: spot bought with borrowed USDT, short perp) and carry_short_spot_pct (minus that funding minus the coin's own borrow rate: the borrowed coin sold spot, long perp); carry_pct is the larger of the two and carry_trade names it. Fees, slippage, the spot to perp spread, the perp leg's margin and whether the coin can be borrowed at that rate and in size are not counted, and neither rate is fixed (carry_note in the answer has the definitions). Recorded hourly by ByKaranteli on every venue whose borrow history it can read; the response names each venue. The series hold the last 24 hours unless hours (up to 720) or asset is passed.",
    inputSchema: {
      asset: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,12}$/).optional().describe("Optional. One asset, e.g. USDT: its rates, carry and full 30-day series."),
      hours: z.coerce.number().int().min(1).max(720).optional().describe("Optional. Hours of hourly series to return (default 24, or the full 720 with asset)."),
    },
    annotations: READ_ONLY,
  },
  async ({ asset, hours }: { asset?: string; hours?: number }) => {
    try {
      const path = "/api/public/borrow-rates";
      return ok(compact(await fetchJson(path), path, (rec, t) => {
        const byAsset = (r: unknown) => !asset || (isRec(r) && String(r.asset).toUpperCase() === asset);
        if (asset) {
          rec.latest = list(rec.latest).filter(byAsset);
          rec.carry = list(rec.carry).filter(byAsset);
          if (list(rec.latest).length === 0) rec.note = `${asset} has no recorded borrow rate; omit asset for every recorded one.`;
        }
        const series = list(rec.series).filter(byAsset).filter(isRec);
        /* Hourly points [ts_ms, value], oldest first; the window ends at the newest point of any series. */
        let newest = 0;
        for (const s of series) for (const p of list(s.points)) if (Array.isArray(p) && Number(p[0]) > newest) newest = Number(p[0]);
        const cutoff = newest - (hours ?? (asset ? 720 : 24)) * 3_600_000;
        let kept = 0;
        let total = 0;
        rec.series = series.map((s) => {
          const points = list(s.points);
          const inWindow = points.filter((p) => Array.isArray(p) && Number(p[0]) > cutoff);
          total += points.length;
          kept += inWindow.length;
          return { ...s, points: inWindow };
        });
        t.note("series[].points", kept, total, "pass hours up to 720, or asset for one asset's full series");
      }));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_fee_table",
  {
    title: "Trading fee schedules per venue, base tier maker and taker",
    description:
      "Call this when the user asks what an exchange charges to trade, how maker and taker fees compare across venues, whether a venue changed its fees, or what a round trip costs on a given notional. Returns base tier maker and taker per venue and market type (median across pairs where the venue prices per pair) and the fee change log, read daily by ByKaranteli from each venue's own fee endpoint.",
    inputSchema: {},
    annotations: READ_ONLY,
  },
  async () => {
    try { return ok(withProvenance(await fetchJson("/api/public/fees"), "/api/public/fees")); } catch (err) { return fail(err); }
  },
);

server.registerTool(
  "get_settlements",
  {
    title: "Expiry calendar and settlement prices across venues",
    description:
      "Call this when the user asks what futures or options expire soon, when the next quarterly expiry is on an exchange, how many contracts settle this week, or at what price a dated future settled. Returns the next 60 days of dated future and option expiries grouped by date, venue and underlying from 54 venues' market lists, plus the settlement prices recorded as dated futures deliver. Without base, the first 30 expiry rows and the 30 newest settlement prices; pass base for one asset's full lists, or limit (up to 300).",
    inputSchema: {
      base: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,16}$/).optional().describe("Optional. One underlying, e.g. BTC: every expiry row and settlement price of that asset."),
      limit: z.coerce.number().int().min(1).max(300).optional().describe("Optional. Rows per list without base (default 30): expiries soonest first, settlements newest first."),
    },
    annotations: READ_ONLY,
  },
  async ({ base, limit }: { base?: string; limit?: number }) => {
    try {
      const path = "/api/public/settlements";
      return ok(compact(await fetchJson(path), path, (rec, t) => {
        if (base) {
          const byBase = (r: unknown) => isRec(r) && String(r.base).toUpperCase() === base;
          rec.upcoming = list(rec.upcoming).filter(byBase);
          rec.recorded = list(rec.recorded).filter(byBase);
          return;
        }
        const n = limit ?? 30;
        rec.upcoming = t.head(rec.upcoming, n, "upcoming", "pass base for one asset, or limit up to 300");
        rec.recorded = t.head(rec.recorded, n, "recorded", "pass base for one asset, or limit up to 300");
      }, base ? undefined : "upcoming"));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_venue_profile",
  {
    title: "Venue profile: everything ByKaranteli records about one exchange",
    description:
      "Call this when the user asks about a specific exchange (Bybit, OKX, Gate, KuCoin, HTX, Bitget, MEXC, BitMEX, Hyperliquid ...): how many contracts it lists, its perp open interest and average funding, its leverage ladders, deposit and withdrawal networks and how many are paused, its base fee schedule, its status uptime and the recent event log (listings, delistings, leverage cuts, withdrawal pauses, incidents). Without venue returns the list of recorded venues.",
    inputSchema: { venue: z.string().optional().describe("string, optional venue id, e.g. bybit") },
    annotations: READ_ONLY,
  },
  async (args) => {
    try {
      return ok(withProvenance(await fetchJson(args.venue ? `/api/public/venues/profile?venue=${encodeURIComponent(String(args.venue).toLowerCase())}` : "/api/public/venues/profile"), args.venue ? `/api/public/venues/profile?venue=${encodeURIComponent(String(args.venue).toLowerCase())}` : "/api/public/venues/profile"));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_withdrawal_status",
  {
    title: "Withdrawal status and network fees: which exchanges paused withdrawals, per asset and network",
    description:
      "Call this when the user asks whether an exchange has paused withdrawals or deposits, which networks are open for an asset, what the withdrawal fee or minimum is on each venue, or which venue is cheapest to withdraw from. Without arguments returns the overview (withdrawals paused right now, ranked, plus recent suspension and resumption events). Pass asset (e.g. USDT) for every venue and network of that asset, and venue (e.g. kucoin) to narrow. Recorded daily by ByKaranteli from 20+ venues' public currency lists. The overview lists the first 30 paused networks and the 30 newest events; pass asset, or limit (up to 400) for more.",
    inputSchema: {
      asset: z.string().optional().describe("string, optional asset code, e.g. USDT"),
      venue: z.string().optional().describe("string, optional venue id, e.g. kucoin"),
      limit: z.coerce.number().int().min(1).max(400).optional().describe("Optional. Rows of the overview lists (paused networks, events) without asset (default 30)."),
    },
    annotations: READ_ONLY,
  },
  async (args) => {
    try {
      const qs = new URLSearchParams();
      if (args.asset) qs.set("asset", String(args.asset).toUpperCase());
      if (args.venue) qs.set("venue", String(args.venue).toLowerCase());
      const q = qs.toString();
      const path = `/api/public/withdrawals${q ? `?${q}` : ""}`;
      const data = await fetchJson(path);
      if (args.asset) return ok(withProvenance(data, path));
      const n = args.limit ?? 30;
      return ok(compact(data, path, (rec, t) => {
        rec.suspended_rows = t.head(rec.suspended_rows, n, "suspended_rows", "pass asset for every venue and network of one asset, or limit up to 400");
        rec.events = t.head(rec.events, n, "events", "pass limit up to 400");
      }, "suspended_rows"));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_leverage_tiers",
  {
    title: "Leverage tiers: max leverage and maintenance margin per perpetual on every venue",
    description:
      "Call this when the user asks how much leverage an exchange allows on a coin, what the maintenance margin or risk limit ladder is, which venue offers the highest leverage for a symbol, or whether an exchange recently cut leverage. Returns the current ladder per venue (tier, floor and cap, max leverage, maintenance margin rate) recorded daily by ByKaranteli, plus a change log. A tier's floor and cap (notional_min, notional_max; cap in the overview) are amounts in the row's currency: a position value in the quote currency where the venue publishes one, the coin amount on a venue that counts contracts, null where no unit is stated; cap_usd is the cap in dollars (source_note in the answer names the venues of each kind). The change log (changes) is newest first: kind max_leverage_change is a move of the first tier's max leverage (before, after), tier_change any other edit of a ladder; changed names what the edit touched (tiers, leverage, margin, cap, sizes) and cap_before and cap_after carry the first tier's cap in cap_currency. An edit whose changed names nothing but cap or sizes moved position size limits and nothing else; changes_7d counts the week's edits and changes_7d_size_only those of size limits alone. A row is the difference between two daily readings of a venue's ladder and states no reason. Pass symbol for one base asset (e.g. SOL) and venue for one exchange by its id (e.g. bybit, okx, binance). Without symbol, the first 30 rows of each list and the first 5 tiers of each ladder; of a shortened change log up to half the rows are moves of max leverage and the rest the newest other edits, so a day of size edits does not push a leverage cut out. Pass symbol for every tier, or limit (up to 300).",
    inputSchema: {
      symbol: z.string().optional().describe("string, optional base asset, e.g. BTC"),
      venue: z.string().optional().describe("string, optional venue id, e.g. bybit"),
      limit: z.coerce.number().int().min(1).max(300).optional().describe("Optional. Rows per list without symbol (default 30)."),
    },
    annotations: READ_ONLY,
  },
  async (args) => {
    try {
      const qs = new URLSearchParams();
      if (args.symbol) qs.set("symbol", String(args.symbol).toUpperCase());
      if (args.venue) qs.set("venue", String(args.venue).toLowerCase());
      const q = qs.toString();
      const path = `/api/public/leverage-tiers${q ? `?${q}` : ""}`;
      const data = await fetchJson(path);
      if (args.symbol) return ok(withProvenance(data, path));
      const n = args.limit ?? 30;
      const more = "pass symbol for every tier of one base asset, or limit up to 300";
      return ok(compact(data, path, (rec, t) => {
        /* venue alone: one flat list of every tier of every contract on that venue (2,000 rows on Bybit). */
        rec.rows = t.head(rec.rows, n, "rows", more);
        rec.compare = t.head(rec.compare, n, "compare", more);
        /* 1.1.14: the route's list is newest first and already keeps up to half of its rows for moves of max
         * leverage; the first 30 of it were one morning's size edits on 6 Dec 2026 and held no leverage move. */
        if (Array.isArray(rec.changes)) {
          const firstPage = sharedChanges(rec.changes, n);
          t.note("changes", firstPage.length, rec.changes.length, "pass limit up to 300; up to half of a shortened list are moves of max leverage");
          rec.changes = firstPage;
        }
        if (isRec(rec.ladders)) {
          const TIERS = 5;
          let kept = 0;
          let total = 0;
          const ladders: Rec = {};
          for (const [base, venues] of Object.entries(rec.ladders)) {
            ladders[base] = list(venues).map((v) => {
              if (!isRec(v)) return v;
              const rows = list(v.rows);
              total += rows.length;
              kept += Math.min(rows.length, TIERS);
              return rows.length > TIERS ? { ...v, rows: rows.slice(0, TIERS) } : v;
            });
          }
          rec.ladders = ladders;
          t.note("ladders.*[].rows", kept, total, "pass symbol for every tier of one base asset");
        }
      }, isRec(data) && Array.isArray(data.rows) ? "rows" : "compare"));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_venue_markets",
  {
    title: "Exchange coverage: OI, volume, funding and pegs across every exchange we snapshot",
    description:
      "Call this when the user asks about total open interest across exchanges, which venues hold the most OI, DEX versus CEX share, funding dispersion between venues, or stablecoin pegs. Returns the latest 10-minute snapshot aggregates across every perpetual and spot feed we poll (the coverage field lists them); pass symbol for one coin's per-venue rows. Without symbol, rows holds the 30 venue markets with the largest open interest; pass symbol, or limit (up to 250) for more. Pass detail \"compact\" for a shorter page or \"full\" for the whole answer.",
    inputSchema: {
      symbol: z.string().optional().describe("string, optional base asset, e.g. BTC"),
      history_days: z.number().int().min(1).max(90).optional().describe("Return the hourly multi-venue open interest history (total, DEX share, OI-weighted funding) for this many days instead of the snapshot"),
      limit: z.coerce.number().int().min(1).max(250).optional().describe("Optional. Venue market rows without symbol, largest open interest first (default 30)."),
      detail: DETAIL,
    },
    annotations: READ_ONLY,
  },
  async (args) => {
    try {
      const path = args.history_days
        ? `/api/public/venues/oi-history?days=${Math.min(90, Math.floor(args.history_days))}`
        : args.symbol ? `/api/public/venues/markets?symbol=${encodeURIComponent(args.symbol.toUpperCase())}` : "/api/public/venues/markets";
      const data = await fetchJson(path);
      const c = wantsCompact(args.detail);
      if (wantsFull(args.detail)) return ok(withProvenance(data, path));
      if (args.history_days) {
        if (!c) return ok(withProvenance(data, path));
        /* compact: the hourly history runs oldest first, so the newest 24 points are its tail. */
        return okDetail("get_venue_markets", args.detail, compact(data, path, (rec, t) => {
          const points = list(rec.points);
          if (points.length > 24) {
            rec.points = points.slice(-24);
            t.note("points", 24, points.length, "omit detail for every point of the window");
          }
        }));
      }
      if (args.symbol && !c) return ok(withProvenance(data, path));
      /* The route lists rows by venue; the board's own ranking is open interest, then 24h volume for the rows
       * without open interest (spot). */
      const n = Number(args.limit ?? (c ? 12 : 30));
      const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : -1);
      return okDetail("get_venue_markets", args.detail, compact(data, path, (rec, t) => {
        const ranked = list(rec.rows).filter(isRec).sort((a, b) => num(b.open_interest_usd) - num(a.open_interest_usd) || num(b.volume_24h_usd) - num(a.volume_24h_usd));
        rec.rows = t.head(ranked, n, "rows", args.symbol ? "omit detail for every venue of this coin" : "pass symbol for one coin's rows on every venue, or limit up to 250");
        if (c && !args.symbol) {
          rec.symbols = t.head(rec.symbols, 12, "symbols", "omit detail for every symbol");
          rec.coverage = t.head(rec.coverage, 15, "coverage", "omit detail for every feed");
        }
      }, "rows"));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_lead_lag",
  {
    title: "Venue lead-lag: who moves first (Coinbase, Kraken, Binance)",
    description:
      "Call this when the user asks which exchange leads price discovery or whether spot or perp moves first. Returns per-pair daily cross-correlations of one-minute returns at lags -3..+3 and the lead asymmetry, with the share of days each venue led. Each pair's daily rows cover the last 7 days (its summary covers the whole window); pass days (up to 30) for more.",
    inputSchema: {
      days: z.coerce.number().int().min(1).max(30).optional().describe("Optional. Daily rows per pair, newest kept (default 7, up to 30)."),
    },
    annotations: READ_ONLY,
  },
  async ({ days }: { days?: number }) => {
    try {
      const path = "/api/public/venues/lead-lag";
      return ok(compact(await fetchJson(path), path, (rec, t) => {
        const n = days ?? 7;
        let kept = 0;
        let total = 0;
        rec.pairs = list(rec.pairs).map((p) => {
          if (!isRec(p) || !Array.isArray(p.days)) return p;
          /* Oldest day first, so the newest n are the tail. */
          total += p.days.length;
          kept += Math.min(p.days.length, n);
          return p.days.length > n ? { ...p, days: p.days.slice(-n) } : p;
        });
        t.note("pairs[].days", kept, total, "pass days up to 30");
      }));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_iv_surface",
  {
    title: "Options implied-volatility surface and 25-delta skew",
    description:
      "Call this when the user asks about implied volatility by strike or expiry, skew, put versus call IV, term structure of IV, or whether downside protection is expensive. Returns the IV surface (expiry x moneyness), per-expiry ATM / 25-delta put and call IV, skew and butterfly, and the constant-30d history, from the daily Deribit chain.",
    inputSchema: { currency: z.enum(["BTC", "ETH"]).optional().describe("BTC or ETH, default BTC") },
    annotations: READ_ONLY,
  },
  async (args) => {
    try {
      const path = `/api/public/options/surface?currency=${args.currency ?? "BTC"}`;
      return ok(withProvenance(await fetchJson(path), path));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_whale_tape",
  {
    title: "Whale tape: $1M+ aggressive sweeps with 24h buy share",
    description:
      "Call this when the user asks about whale trades, large market orders, or whether big players are buying or selling right now. Returns recent $1M+ aggressive market sweeps recorded live from our own sockets (each row is one sweep: same-side prints on a symbol summed over a short rolling window; a long burst continues in the next row) and 24h aggregates with the buy share.",
    inputSchema: {},
    annotations: READ_ONLY,
  },
  async () => {
    try {
      return ok(withProvenance(await fetchJson("/api/public/whales"), "/api/public/whales"));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_correlations",
  {
    title: "Crypto correlation matrix",
    description:
      "Call this when the user asks how correlated two coins are, for decorrelated pairs, or how tightly alts track BTC. Returns the 30-day rolling Pearson correlation matrix of daily returns across the top perpetuals. Pass detail \"compact\" for a shorter page or \"full\" for the whole answer.",
    inputSchema: { detail: DETAIL },
    annotations: READ_ONLY,
  },
  async ({ detail }: { detail?: Detail }) => {
    try {
      const path = "/api/public/correlations";
      const data = withProvenance(await fetchJson(path), path);
      if (!wantsCompact(detail) || !isRec(data)) return ok(data);
      /* compact: the pairs that involve BTC or ETH, each pair once (the whole matrix is 400 cells). */
      const cells = list(data.cells).filter(isRec);
      const majors = new Set(["BTCUSDT", "ETHUSDT"]);
      const seen = new Set<string>();
      const kept = cells.filter((c) => {
        const a = String(c.symbolA);
        const b = String(c.symbolB);
        if (a === b || (!majors.has(a) && !majors.has(b))) return false;
        const key = [a, b].sort().join("|");
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      return okDetail("get_correlations", detail, { ...data, cells: kept, trimmed: [{ field: "cells", returned: kept.length, total: cells.length, more: "omit detail for the whole matrix" }] });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_new_listings",
  {
    title: "New and delisted perpetual contracts",
    description:
      "Call this when the user asks what new perpetuals were listed, which exchange listed a coin first, or about delistings. Returns listings and delistings across every exchange the hourly scan covers. last_scan_at is the newest scan an exchange answered and scans the last answered scan of each exchange: one more than ten minutes behind last_scan_at did not answer the last scan, and what it listed or delisted since its own time is not in the answer yet. Pass detail \"compact\" for a shorter page or \"full\" for the whole answer.",
    inputSchema: {
      days: z.number().int().min(1).max(30).optional().describe("Window in days, 1-30 (default 30). Longer listing history is the listings dataset at bykaranteli.com/data."),
      detail: DETAIL,
    },
    annotations: READ_ONLY,
  },
  async (args) => {
    try {
      const path = `/api/public/listings?days=${args.days && args.days > 0 ? Math.floor(args.days) : 30}`;
      const data = await fetchJson(path);
      if (!wantsCompact(args.detail)) return ok(withProvenance(data, path));
      /* compact: the newest 15 listings and 10 delistings (the route lists newest first). */
      return okDetail("get_new_listings", args.detail, compact(data, path, (rec, t) => {
        rec.listed = t.head(rec.listed, 15, "listed", "omit detail for the whole window");
        rec.delisted = t.head(rec.delisted, 10, "delisted", "omit detail for the whole window");
      }));
    } catch (err) {
      return fail(err);
    }
  },
);

/* Daily series boards (macro, network): a call without days reads the route's shortest window (30 days) and keeps the
 * newest 7 points of each series; a call with days gets the whole window it asked for. */
async function dailySeries(route: string, days: number | undefined, key: string | undefined): Promise<ToolResult> {
  const wanted = days && days > 0 ? Math.floor(days) : undefined;
  const path = `${route}?days=${wanted ?? 30}`;
  const data = await fetchJson(path);
  /* series narrows the answer to one key, so a long window of one series fits where every series would not. */
  const narrowed = key && isRec(data) && isRec(data.series)
    ? (() => {
        if (!Object.hasOwn(data.series, key)) throw new InputError(`series must be one of ${Object.keys(data.series).join(", ")}.`);
        return { ...data, series: { [key]: data.series[key] } };
      })()
    : data;
  if (wanted) {
    const answer = withProvenance(narrowed, path);
    /* Every series over a long window can pass the ceiling (macro, 365 days: 146k characters); name the keys that
     * fit instead of the generic ceiling note. */
    if (!key && isRec(data) && isRec(data.series) && JSON.stringify(answer).length > MAX_RESULT_CHARS) {
      const keys = Object.keys(data.series);
      return ok({
        truncated: true,
        limit: MAX_RESULT_CHARS,
        note: `Every series over ${wanted} days does not fit one answer. Pass series (one of series_keys) for one key over this window, or fewer days for all of them.`,
        series_keys: keys,
        ...(isRec(data.latest) ? { latest: data.latest } : {}),
      });
    }
    return ok(answer);
  }
  return ok(compact(narrowed, path, (rec, t) => {
    if (!isRec(rec.series)) return;
    const POINTS = 7;
    let kept = 0;
    let total = 0;
    const series: Rec = {};
    for (const [key, points] of Object.entries(rec.series)) {
      const all = list(points);
      total += all.length;
      kept += Math.min(all.length, POINTS);
      /* Oldest date first, so the newest points are the tail. */
      series[key] = all.length > POINTS ? all.slice(-POINTS) : points;
    }
    rec.series = series;
    t.note("series.*", kept, total, "pass days (30 to 4000) for the daily series, and series for one key over a long window");
  }));
}

server.registerTool(
  "get_macro_liquidity",
  {
    title: "Macro liquidity: Fed funds, 10y, balance sheet, RRP, stablecoin supply",
    description:
      "Call this when the user asks about macro liquidity, the Fed balance sheet, reverse repo, rates or stablecoin supply in relation to crypto. Returns the recorded daily series and latest values. Without days, each series holds its newest 7 points; pass days for the daily series, and series for one key over a long window.",
    inputSchema: {
      days: z.number().int().min(30).max(4000).optional().describe("Window in days, 30-4000; the route clamps to that range. Omit for the newest 7 points of each series."),
      series: z.string().trim().regex(/^[a-z0-9_]{2,60}$/).optional().describe("Optional. One series key from the answer's series field, e.g. fred_walcl_busd."),
    },
    annotations: READ_ONLY,
  },
  async (args) => {
    try {
      return await dailySeries("/api/public/macro", args.days, args.series);
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_network_health",
  {
    title: "Bitcoin network health from our own node",
    description:
      "Call this when the user asks about Bitcoin hashrate, difficulty or block fees (our node runs blocksonly, so there is no mempool series). Returns the recorded daily series and latest values measured on ByKaranteli's own node. Without days, each series holds its newest 7 points; pass days for the daily series, and series for one key over a long window.",
    inputSchema: {
      days: z.number().int().min(30).max(4000).optional().describe("Window in days, 30-4000; the route clamps to that range. Omit for the newest 7 points of each series."),
      series: z.string().trim().regex(/^[a-z0-9_]{2,60}$/).optional().describe("Optional. One series key from the answer's series field, e.g. btc_hashrate_ehs."),
    },
    annotations: READ_ONLY,
  },
  async (args) => {
    try {
      return await dailySeries("/api/public/network", args.days, args.series);
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_liqmap",
  {
    title: "LiqMap: estimated liquidation clusters with real prints overlaid",
    description:
      "Call this when the user asks where liquidation clusters or liquidity pools sit for a perpetual, where leveraged longs/shorts would get liquidated, or for a liquidation heatmap reading. Covers the crypto perps and the stock and commodity perps: gold is XAU, silver XAG, WTI crude oil CL, Brent BZ, natural gas NATGAS, copper COPPER, platinum XPT, palladium XPD, stocks their ticker (TSLA, NVDA). Returns the LiqMap snapshot for one symbol: modeled liquidation levels by price, zone aggregates and real liquidation prints from every liquidation venue ByKaranteli counts (listed on bykaranteli.com/coverage). On the Free plan the 24h view; on Builder and higher plans every timeframe from 1h to 30d. By default the 30 real levels nearest the price and the 30 largest real prints; pass detail \"full\" for all of them. Pass detail \"compact\" for a shorter page or \"full\" for the whole answer.",
    inputSchema: {
      symbol: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z0-9]{2,20}$/)
        .optional()
        .describe("Symbol like BTCUSDT (bare BTC accepted). Commodity perps use the contract code: XAU gold, XAG silver, CL WTI crude, BZ Brent, NATGAS, COPPER, XPT platinum, XPD palladium; stocks their ticker (TSLA). Default BTCUSDT."),
      timeframe: z
        .enum(["1h", "4h", "12h", "24h", "3d", "1w", "30d"])
        .optional()
        .describe("Model window. Default 24h, the only one on the Free plan; Builder and higher plans get every window."),
      detail: DETAIL,
    },
    annotations: READ_ONLY,
  },
  async ({ symbol, timeframe, detail }: { symbol?: string; timeframe?: string; detail?: Detail }) => {
    try {
      const raw = symbol ?? "BTCUSDT";
      const sym = raw.endsWith("USDT") ? raw : `${raw}USDT`;
      const path = `/api/liqmap/public?symbol=${encodeURIComponent(sym)}&timeframe=${encodeURIComponent(timeframe ?? "24h")}`;
      const data = await fetchJson(path);
      const page = `/liqmap/${sym.replace(/USDT$/, "").toLowerCase()}`;
      const full = { ...(data as Record<string, unknown>), source: `${PUBLIC_URL}${page}`, provenance: provenanceFor(data, path, page) };
      if (wantsFull(detail)) return ok(full);
      const N = wantsCompact(detail) ? 12 : 30;
      const P = wantsCompact(detail) ? 10 : 30;
      return okDetail("get_liqmap", detail, trimmedAnswer(full, (rec, t) => {
        if (isRec(rec.real_levels) && Array.isArray(rec.real_levels.levels) && rec.real_levels.levels.length > N) {
          /* The levels nearest the price, kept in the route's price order. */
          const levels = rec.real_levels.levels as unknown[];
          const dist = (l: unknown) => (isRec(l) && typeof l.distance_pct === "number" ? Math.abs(l.distance_pct) : Infinity);
          const nearest = new Set([...levels].sort((a, b) => dist(a) - dist(b)).slice(0, N));
          rec.real_levels = { ...rec.real_levels, levels: levels.filter((l) => nearest.has(l)) };
          t.note("real_levels.levels", N, levels.length, 'pass detail \"full\" for every level');
        }
        if (isRec(rec.real_liquidations)) {
          /* Largest print first (the route orders prints by size). */
          rec.real_liquidations = { ...rec.real_liquidations, points: t.head(rec.real_liquidations.points, P, "real_liquidations.points", 'pass detail \"full\" for every print') };
        }
      }));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_tradfi_board",
  {
    /* 1.1.14: the list of markets is the route's (web: lib/tradfi.ts TRADFI_MARKETS; a test of the web reads every
     * name of it in this description and in the market parameter, and passes each through the parameter's pattern).
     * The list here was written by hand and went stale: Taiwanese equities and the currency pair were on the board
     * from 4 Dec 2026, the tool did not name their markets, and its pattern (three letters at least) refused FX.
     * 1.1.17: venue coinbase_us answers with the stock and index perpetual futures of Coinbase Derivatives, the US
     * exchange, from the site's ten minute record of the exchange's product list (/api/public/us-perps; without a
     * symbol the route's tradfi=1 rows, so the first page is not the exchange's crypto contracts, whose dollar
     * open interest was about twelve times that of its stock and index contracts on 18 Dec 2026). The description
     * repeats the two figures a reader would otherwise take for the Binance board's: the funding round is hourly
     * and the open interest is an end of day count. The symbol pattern takes one character and a dot since this
     * version: V is Visa's ticker and BRK.B Berkshire's (it asked for two characters of letters and digits). */
    title: "TradFi perpetuals: stock, index, commodity and currency perps on Binance; stock and index perps on Coinbase Derivatives (US regulated)",
    description:
      "Call this when the user asks about stock perpetuals (TSLA, NVDA, AAPL, gold, S&P 500...), tokenized-equity perps, TradFi perp funding rates, open interest, liquidations, which exchanges list a stock perp, whether the equity session is open, or stock and index perpetual futures on a US regulated exchange (Coinbase Derivatives). Returns Binance's TradFi perpetual board: per contract mark, index, basis, funding, 24h change and volume, open interest, 24h recorded liquidations, other venues listing the same underlying, and the trading-session state per market. Filter by market (EQUITY, HK_EQUITY, KR_EQUITY, TW_EQUITY, CN_EQUITY, COMMODITY, INDEX, FX, PREMARKET, OTHER) or one symbol: by_market in the answer counts the contracts each market holds now, a market without a contract answers no rows, and OTHER is an underlying type the board has no market for yet. Pass venue coinbase_us for the stock and index perpetual futures of Coinbase Derivatives, a US exchange regulated by the CFTC, read from its public product list every ten minutes: per contract the last price, the last hourly funding round and that round on an 8 hour basis (null while the contract's session is closed, when the exchange publishes no rate), the exchange's end of day count of open contracts and its dollar value (it changes once a trading day and is not a live figure), 24h volume, the session state and the Binance contract on the same stock; there symbol is a ticker of the underlying or the exchange's contract code (AAPL, V or VISA, US5), looked up among the stock and index contracts, and market is not taken. Without symbol, the first 30 contracts by open interest; pass symbol, or limit (up to 150) for more.",
    inputSchema: {
      market: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z_]{2,16}$/)
        .optional()
        .describe("Market filter: EQUITY | HK_EQUITY | KR_EQUITY | TW_EQUITY | CN_EQUITY | COMMODITY | INDEX | FX | PREMARKET | OTHER"),
      symbol: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z0-9.]{1,24}$/)
        .optional()
        .describe("One Binance TradFi symbol, e.g. TSLAUSDT; with venue coinbase_us a stock ticker or the exchange's contract code, e.g. AAPL, V or US5"),
      venue: z
        .enum(["binance", "coinbase_us"])
        .optional()
        .describe("Optional. binance (default): the Binance TradFi board. coinbase_us: the stock and index perpetual futures of Coinbase Derivatives, a US exchange regulated by the CFTC."),
      limit: z.coerce.number().int().min(1).max(150).optional().describe("Optional. Contracts without symbol, largest open interest first (default 30)."),
    },
    annotations: READ_ONLY,
  },
  async ({ market, symbol, venue, limit }: { market?: string; symbol?: string; venue?: "binance" | "coinbase_us"; limit?: number }) => {
    try {
      if (venue === "coinbase_us") {
        if (market) throw new InputError("market filters the Binance board; with venue coinbase_us pass symbol (a stock ticker or the exchange's contract code, for example AAPL, V or US5) or no filter");
        /* A ticker is looked up among the stock and index contracts alone (the route's ?symbol= with tradfi=1): the
         * exchange's contract code PEP is its PEPE contract, PepsiCo is PEPSI on the underlying PEP and Visa is VISA
         * on V. The route matches the code or the underlying's ticker and reads a Binance symbol without its USDT. */
        const usPath = symbol ? `/api/public/us-perps?tradfi=1&symbol=${encodeURIComponent(symbol)}` : "/api/public/us-perps?tradfi=1";
        const usData = await fetchJson(usPath);
        if (symbol) return ok(withProvenance(usData, usPath));
        return ok(compact(usData, usPath, (rec, t) => {
          rec.rows = t.head(rec.rows, limit ?? 30, "rows", "pass symbol, or limit up to 150");
        }, "rows"));
      }
      const params = new URLSearchParams();
      if (market) params.set("market", market);
      if (symbol) params.set("symbol", symbol);
      const qs = params.toString();
      const path = `/api/public/tradfi${qs ? `?${qs}` : ""}`;
      const data = await fetchJson(path);
      if (symbol) return ok(withProvenance(data, path));
      return ok(compact(data, path, (rec, t) => {
        rec.rows = t.head(rec.rows, limit ?? 30, "rows", "pass symbol, market, or limit up to 150");
      }, "rows"));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_rsi_heatmap",
  {
    title: "RSI heatmap: Wilder RSI(14) on eight timeframes for the top-400 crypto perps and every TradFi perp",
    description:
      "Call this when the user asks which coins are overbought or oversold, for a crypto RSI heatmap, multi-timeframe RSI, or one contract's RSI on 15m, 1h, 4h, 12h, 1d, 3d, 1w or 1M. Returns the live board for the top-400 Binance crypto perps by volume plus every TradFi perp, with overbought/oversold counts per interval. Filter by symbol or kind (crypto|tradfi), sort by an interval. Without symbol, the first 30 rows (by volume, or by the sort interval); pass limit (up to 400) for more, or order asc with sort for the most oversold first.",
    inputSchema: {
      symbol: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,24}$/).optional().describe("One Binance symbol, e.g. BTCUSDT"),
      kind: z.enum(["crypto", "tradfi"]).optional().describe("crypto | tradfi"),
      sort: z.enum(["15m", "1h", "4h", "12h", "1d", "3d", "1w", "1M"]).optional().describe("Interval to sort by, descending"),
      order: z.enum(["desc", "asc"]).optional().describe("Optional. With sort: desc (default, most overbought first) or asc (most oversold first)."),
      limit: z.coerce.number().int().min(1).max(400).optional().describe("Optional. Rows without symbol (default 30)."),
    },
    annotations: READ_ONLY,
  },
  async ({ symbol, kind, sort, order, limit }: { symbol?: string; kind?: string; sort?: string; order?: "desc" | "asc"; limit?: number }) => {
    try {
      const params = new URLSearchParams();
      if (symbol) params.set("symbol", symbol);
      if (kind) params.set("kind", kind);
      if (sort) params.set("sort", sort);
      const qs = params.toString();
      const path = `/api/public/rsi${qs ? `?${qs}` : ""}`;
      const data = await fetchJson(path);
      if (symbol) return ok(withProvenance(data, path));
      return ok(compact(data, path, (rec, t) => {
        let rows = list(rec.rows);
        if (sort && order === "asc") {
          /* The route sorts descending; reversed, rows without a reading on that interval stay last. */
          const has = (r: unknown) => isRec(r) && isRec(r.rsi) && typeof r.rsi[sort] === "number";
          rows = [...rows.filter(has).reverse(), ...rows.filter((r) => !has(r))];
        }
        rec.rows = t.head(rows, limit ?? 30, "rows", "pass symbol, kind, or limit up to 400 (with sort and order asc for the lowest readings)");
      }, "rows"));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_cycle_indicators",
  {
    title: "Bitcoin cycle indicators: Pi Cycle, Mayer, 200W MA, Puell, S2F",
    description:
      "Call this when the user asks whether Bitcoin is near a cycle top or bottom by the classic indicators, about the Pi Cycle Top, Mayer Multiple, 200-week moving average, 2-year MA multiplier, golden ratio multiple, profitable days, stock-to-flow, Puell Multiple or Bitfinex margin positioning. Returns the latest readings, the Pi Cycle cross dates on record, and optionally the daily series (recomputed nightly from a first-party close record since 2012). Levels, not forecasts.",
    inputSchema: {
      days: z.number().int().min(30).max(10000).optional().describe("Window in days for the series (default 730)"),
      include_points: z.boolean().optional().describe("Include the daily series (large). Default false: latest values and cross dates only."),
    },
    annotations: READ_ONLY,
  },
  async ({ days, include_points }: { days?: number; include_points?: boolean }) => {
    try {
      const path = `/api/public/indicators?days=${days && days > 0 ? Math.floor(days) : 730}${include_points ? "" : "&points=0"}`;
      return ok(withProvenance(await fetchJson(path), path));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_hl_whales",
  {
    title: "Hyperliquid whale tracker: the large accounts, long vs short, positions, changes",
    description:
      "Call this when the user asks what Hyperliquid whales are doing, whether the biggest Hyperliquid accounts are net long or short a coin, for the largest open positions with liquidation prices, or what large accounts just opened, closed or flipped. Returns the live board of Hyperliquid's large accounts (every account whose open perpetual positions add up to a large sum, found in the venue's public fill record, together with the largest accounts by equity on its public leaderboard; positions are read on the main dex and on the builder-deployed dexes (markets such as xyz:NVDA), the largest accounts every 5 minutes and the others in turn at the pace the venue's request limit allows (the answer's note gives the measured interval and its day); an account that trades a net $1,000,000 of a single coin between two readings is read at once; addresses only) and with events the last 200 position changes. Without coin, the 30 largest coins and positions; pass coin, or limit (up to 200) for more. Pass detail \"compact\" for a shorter page or \"full\" for the whole answer.",
    inputSchema: {
      coin: z.string().trim().regex(/^(?:[A-Za-z0-9]{1,10}:)?[A-Za-z0-9]{1,24}$/).optional().describe("One coin as Hyperliquid names it, e.g. BTC, kPEPE, xyz:NVDA (a builder-deployed market carries its dex in front; any case)"),
      events: z.boolean().optional().describe("Include the last 200 position change events"),
      limit: z.coerce.number().int().min(1).max(200).optional().describe("Optional. Coins and positions without coin, largest first (default 30)."),
      detail: DETAIL,
    },
    annotations: READ_ONLY,
  },
  async ({ coin, events, limit, detail }: { coin?: string; events?: boolean; limit?: number; detail?: Detail }) => {
    try {
      const params = new URLSearchParams();
      if (coin) params.set("coin", coin);
      if (events) params.set("events", "1");
      const qs = params.toString();
      const path = `/api/public/hyperliquid-whales${qs ? `?${qs}` : ""}`;
      const data = await fetchJson(path);
      if (coin || wantsFull(detail)) return okDetail("get_hl_whales", detail, withProvenance(data, path));
      return okDetail("get_hl_whales", detail, compact(data, path, (rec, t) => {
        const n = limit ?? (wantsCompact(detail) ? 10 : 30);
        rec.by_coin = t.head(rec.by_coin, n, "by_coin", "pass coin, or limit up to 200");
        rec.positions = t.head(rec.positions, n, "positions", "pass coin, or limit up to 200");
      }, "positions"));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_positioning",
  {
    title: "Positioning: long/short ratios, taker buy/sell and CVD across exchanges",
    description:
      "Call this when the user asks about the long/short ratio, whether retail or top traders are net long or short, the taker buy/sell ratio, or CVD (cumulative volume delta) for a perpetual. Returns exchange-published statistics for the 30 most traded Binance USDT perps on every perpetual venue the positioning board records (Binance global and top-trader ratios, Bybit share long, OKX ratios and taker volume, Gate account and top-trader ratios, HTX elite ratios, Bitget account and position ratios) and CVD series for BTC, ETH and SOL; refreshed every 15 minutes. Without symbol, the 10 most traded perps and the newest 24 points of each CVD series; pass symbol, limit or cvd_points for more. Pass detail \"compact\" for a shorter page or \"full\" for the whole answer.",
    inputSchema: {
      symbol: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,24}$/).optional().describe("One Binance symbol, e.g. BTCUSDT"),
      limit: z.coerce.number().int().min(1).max(30).optional().describe("Optional. Perps without symbol, most traded first (default 10, up to 30)."),
      cvd_points: z.coerce.number().int().min(1).max(288).optional().describe("Optional. Newest points per CVD series (1h and 5m); default 24 without symbol, every point with one."),
      detail: DETAIL,
    },
    annotations: READ_ONLY,
  },
  async ({ symbol, limit, cvd_points, detail }: { symbol?: string; limit?: number; cvd_points?: number; detail?: Detail }) => {
    try {
      const path = `/api/public/positioning${symbol ? `?symbol=${encodeURIComponent(symbol)}` : ""}`;
      const data = await fetchJson(path);
      const c = wantsCompact(detail);
      const points = cvd_points ?? (symbol ? (c ? 24 : undefined) : c ? 12 : 24);
      if (wantsFull(detail) || (symbol && points === undefined)) return ok(withProvenance(data, path));
      return okDetail("get_positioning", detail, compact(data, path, (rec, t) => {
        if (!symbol) rec.rows = t.head(rec.rows, limit ?? (c ? 6 : 10), "rows", "pass symbol, or limit up to 30");
        if (points !== undefined && isRec(rec.cvd)) {
          const kept: Record<string, number> = {};
          const total: Record<string, number> = {};
          const cvd: Rec = {};
          for (const [sym, intervals] of Object.entries(rec.cvd)) {
            if (!isRec(intervals)) {
              cvd[sym] = intervals;
              continue;
            }
            const out: Rec = {};
            for (const [interval, series] of Object.entries(intervals)) {
              const all = list(series);
              total[interval] = (total[interval] ?? 0) + all.length;
              kept[interval] = (kept[interval] ?? 0) + Math.min(all.length, points);
              /* Oldest point first, so the newest are the tail. */
              out[interval] = all.length > points ? all.slice(-points) : series;
            }
            cvd[sym] = out;
          }
          rec.cvd = cvd;
          for (const interval of Object.keys(total)) t.note(`cvd.*.${interval}`, kept[interval], total[interval], "pass symbol for its full CVD, or cvd_points up to 288");
        }
      }, symbol ? undefined : "rows"));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_desk_notes",
  {
    title: "Desk notes: short dated observations the ByKaranteli desk wrote from its own recorded derivatives data",
    description:
      "Call this when the user asks what happened in crypto derivatives today or on a date, what the desk observed, what moved in funding, open interest, liquidations, options, ETF flows or exchange premiums, or wants a dated, quotable sentence with its number and time. Returns the desk's notes newest first: each is one observation written by the desk writer (an AI model) from the platform's own recorded data and checked against it before publishing, with its publish time in UTC, the card's data time, the desk's 0 to 10 news value, the board it read from, the coins it names and its permanent URL. Information about the data, never advice. Default the newest 25 notes of the last 24 hours (count says how many came back; limit up to 100 for more); pass day for one UTC day, since for a window up to 7 days back (50 notes unless limit says otherwise), type for one card type (funding-arb, liqmap-btc, event-liq-burst, ...), lang for zh, ru or ko text. Pass detail \"compact\" for a shorter page or \"full\" for the whole answer.",
    inputSchema: {
      day: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("One UTC day, YYYY-MM-DD"),
      since: z.string().trim().max(40).optional().describe("ISO time; notes published at or after it, at most 7 days back (ignored with day)"),
      type: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{0,60}$/).optional().describe("One card type, e.g. funding-arb, liqmap-btc, event-liq-burst"),
      lang: z.enum(["en", "zh", "ru", "ko"]).optional().describe("Text language (default en); a note without that translation comes back in English"),
      limit: z.number().int().min(1).max(100).optional().describe("Notes to return, 1..100 (default 25 for the last 24 hours, 50 with day or since)"),
      detail: DETAIL,
    },
    annotations: READ_ONLY,
  },
  async ({ day, since, type, lang, limit, detail }: { day?: string; since?: string; type?: string; lang?: string; limit?: number; detail?: Detail }) => {
    try {
      const q = new URLSearchParams();
      if (day) q.set("day", day);
      else if (since) q.set("since", since);
      if (type) q.set("type", type);
      if (lang && lang !== "en") q.set("lang", lang);
      /* 0.36.1: a day of forty notes answered 47,000 characters without arguments; the first page is 25. */
      if (limit) q.set("limit", String(limit));
      else if (wantsCompact(detail)) q.set("limit", "10");
      else if (!day && !since && !wantsFull(detail)) q.set("limit", "25");
      const qs = q.toString();
      const path = `/api/public/desk${qs ? `?${qs}` : ""}`;
      return okDetail("get_desk_notes", detail, withProvenance(await fetchJson(path), path));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_turkey_premium",
  {
    title: "Turkey Premium Index: what lira buyers pay above the world price, with TRY reference prices from Turkish venues",
    description:
      "Call this when the user asks about Bitcoin, Ether or USDT prices in Turkish lira, the Turkey premium, the USDT/TRY rate or dollar premium in Turkey, or which Turkish exchanges (BtcTurk, Bitlo, CoinTR, OKX TR, Binance TR, Bybit TR, Bitexen; KuCoin TR contributes the USDT pairs only) trade above or below the global price. Returns the live board: the Turkey Premium Index (what a lira buyer pays for bitcoin against the global dollar price at the official exchange rate, in bps) with its dollar leg and crypto leg, a 0-100 score (50 = world price) and regime, 24h and 7d averages and the same-sign streak; then five reference prices (median of eligible order books), per-venue book status, spread, depth and each venue's implied premium. Pass pair and history_days for 15-minute history of one pair. Without pair, the daily rows cover the last 7 days; pass pair, or daily_days (up to 30) for more. Pass detail \"compact\" for a shorter page or \"full\" for the whole answer.",
    inputSchema: {
      pair: z.string().trim().toUpperCase().regex(/^(BTC-TRY|ETH-TRY|USDT-TRY|BTC-USDT|ETH-USDT)$/).optional().describe("Pair: BTC-TRY, ETH-TRY, USDT-TRY, BTC-USDT or ETH-USDT"),
      history_days: z.number().int().min(1).max(30).optional().describe("Include 15-minute index history for the pair, 1..30 days"),
      daily_days: z.coerce.number().int().min(1).max(30).optional().describe("Optional. Days of daily rows, newest first (default 7 without pair, every recorded day with one)."),
      detail: DETAIL,
    },
    annotations: READ_ONLY,
  },
  async ({ pair, history_days, daily_days, detail }: { pair?: string; history_days?: number; daily_days?: number; detail?: Detail }) => {
    try {
      const q = new URLSearchParams();
      if (pair) q.set("pair", pair);
      if (history_days) q.set("days", String(history_days));
      const qs = q.toString();
      const path = `/api/public/turkey-premium${qs ? `?${qs}` : ""}`;
      const data = await fetchJson(path);
      const c = wantsCompact(detail);
      const wantDays = daily_days ?? (pair ? (c ? 3 : undefined) : c ? 3 : 7);
      if (wantsFull(detail)) return ok(withProvenance(data, path));
      if (wantDays === undefined && !c) return ok(withProvenance(data, path));
      return okDetail("get_turkey_premium", detail, compact(data, path, (rec, t) => {
        if (wantDays !== undefined) {
          const daily = list(rec.daily);
          const keep = newestDates(daily, wantDays);
          const kept = daily.filter((r) => isRec(r) && keep.has(String(r.date)));
          t.note("daily", kept.length, daily.length, "pass pair, or daily_days up to 30");
          rec.daily = kept;
        }
        if (c) {
          /* The 15-minute history (history.points) runs oldest first: the newest 24 points are its tail. */
          if (isRec(rec.history) && Array.isArray(rec.history.points) && rec.history.points.length > 24) {
            const points = rec.history.points;
            rec.history = { ...rec.history, points: points.slice(-24) };
            t.note("history.points", 24, points.length, 'pass detail \"full\" for every point');
          }
          if (isRec(rec.pairs)) {
            const pairs: Rec = {};
            for (const [key, value] of Object.entries(rec.pairs)) {
              pairs[key] = isRec(value) ? { ...value, venues: t.head(value.venues, 5, `pairs.${key}.venues`, 'pass detail \"full\" for every venue') } : value;
            }
            rec.pairs = pairs;
          }
        }
      }));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_data_proof",
  {
    title: "BYK Data Layer: on-chain proof that a ByKaranteli number was sealed, signed and anchored on Solana and Base",
    description:
      "Call this when the user asks whether ByKaranteli data can be verified or was changed afterwards, about the BYK Data Layer, on-chain proofs of market data, or wants the proof behind one sealed number. Every 5 minutes a catalog of derived feeds (funding composite, aggregate open interest, liquidations, depth within 2%, pressure scores, Kimchi and Turkey premiums) is sealed into one Merkle root, signed and written to Solana mainnet, and attested on Base once a day. With no arguments returns the stream overview: network, epochs and records sealed, final anchors and the newest epochs with explorer links. Pass feed and asset for one record's proof (value, 104-byte leaf, Merkle path, signed manifest, signature, Solana and Base anchors) at the newest epoch or at sequence; sequence alone for one epoch; catalog for the feed list. result ANCHORED means ByKaranteli signed it and an anchor is final; the protocol verdict is reached from the chains alone at https://bykaranteli.com/proof.",
    inputSchema: {
      feed: z.string().trim().toUpperCase().regex(/^BYK\.[A-Z0-9_.]{3,60}$/).optional().describe("Feed id from the catalog, e.g. BYK.FUNDING.COMPOSITE.B"),
      asset: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,10}$/).optional().describe("Asset of the feed: BTC, ETH, SOL, XRP, DOGE, BNB, USDT or ALL"),
      sequence: z.number().int().min(0).optional().describe("Epoch sequence; omit for the newest"),
      catalog: z.boolean().optional().describe("true: list every sealed feed with its unit and methodology"),
    },
    annotations: READ_ONLY,
  },
  async ({ feed, asset, sequence, catalog }: { feed?: string; asset?: string; sequence?: number; catalog?: boolean }) => {
    try {
      const route = ((): string | null => {
    if (catalog) return "/api/v1/proof/catalog";
    if (feed && asset) return `/api/v1/proof/proofs/${sequence ?? "latest"}/${encodeURIComponent(feed)}/${encodeURIComponent(asset)}`;
    if (feed || asset) return null;
    if (sequence !== undefined) return `/api/v1/proof/epochs/${sequence}`;
    return "/api/v1/proof";
      })();
      if (!route) throw new InputError("pass feed and asset together (for example feed BYK.FUNDING.COMPOSITE.B and asset BTC), or neither.");
      return ok(withProvenance(await fetchJson(route), route));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_jupiter_perps",
  {
    title: "Jupiter Perps (Solana): exact long/short OI, utilization, borrow rates, weekly top traders",
    description:
      "Call this when the user asks about Jupiter perpetuals on Solana: long versus short open interest per market (SOL, ETH, BTC) read from the on-chain custody state, pool utilization and hourly borrow rates, JLP pool AUM and APR, 24h volume, or the week's top traders by realized PnL. Pass base and history_days for the hourly OI history.",
    inputSchema: {
      base: z.string().trim().toUpperCase().regex(/^(SOL|ETH|BTC)$/).optional().describe("Market base: SOL, ETH or BTC"),
      history_days: z.number().int().min(1).max(30).optional().describe("Include hourly OI history for the base, 1..30 days"),
    },
    annotations: READ_ONLY,
  },
  async ({ base, history_days }: { base?: string; history_days?: number }) => {
    try {
      const q = new URLSearchParams();
      if (base) q.set("base", base);
      if (history_days) q.set("days", String(history_days));
      const qs = q.toString();
      const path = `/api/public/jupiter${qs ? `?${qs}` : ""}`;
      return ok(withProvenance(await fetchJson(path), path));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_market_profile",
  {
    title: "Market Profile: daily TPO profile of a perpetual, point of control, value area, initial balance, naked POCs",
    description:
      "Call this when the user asks about a perpetual's Market Profile, TPO profile, point of control (POC), value area (VAH, VAL), initial balance or naked (untested) points of control. Returns one row per closed UTC day from ByKaranteli's own one-minute bars of the Binance USDT-M perpetual (30-minute TPO periods, buckets of 0.05% of the day's open, 70% value area, first-hour initial balance, volume point of control), the naked points of control of the last 60 recorded days and the latest day's profile per price bucket. Symbols without recorded minute bars return no_profile.",
    inputSchema: {
      symbol: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,20}$/).optional().describe("Ticker such as BTC or BTCUSDT (default BTC)"),
      days: z.number().int().min(1).max(30).optional().describe("Closed UTC days, newest first, 1..30 (default 7)"),
    },
    annotations: READ_ONLY,
  },
  async ({ symbol, days }: { symbol?: string; days?: number }) => {
    try {
      const q = new URLSearchParams();
      q.set("symbol", symbol ?? "BTC");
      if (days) q.set("days", String(days));
      const path = `/api/public/market-profile?${q.toString()}`;
      return ok(withProvenance(await fetchJson(path), path));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_options_chain",
  {
    title: "Options chain hour by hour: open interest and IV per expiry and strike, the change over 1h and 24h, the ATM IV path",
    description:
      "Call this when the user asks how the BTC or ETH option chain moved today or over the last day: open interest and mark IV per expiry and strike from ByKaranteli's own hourly capture of every listed venue, the change over the last hour and the last 24 hours, and the front expiry's ATM IV hour by hour. The Free plan lists the largest strikes; Builder and higher plans list every strike. Recorded from 2026-09-30, so the first days carry a short history.",
    inputSchema: {
      currency: z.enum(["BTC", "ETH"]).optional().describe("BTC or ETH (default BTC)"),
      venue: z.enum(["all", "deribit", "bybit", "binance", "okx", "delta"]).optional().describe("One venue or all (default all)"),
      expiry: z.string().trim().toUpperCase().regex(/^\d{1,2}[A-Z]{3}\d{2}$/).optional().describe("One expiry as DDMONYY (day, three letter month, two digit year), taken from the expiries the answer lists: an expiry that is not listed, or less than a day out, is refused and the refusal names the accepted ones. Default: every expiry."),
      strikes: z.enum(["top", "all"]).optional().describe("top (largest strikes) or all (Builder and higher plans)"),
    },
    annotations: READ_ONLY,
  },
  async ({ currency, venue, expiry, strikes }: { currency?: string, venue?: string, expiry?: string, strikes?: string }) => {
    try {
      const q = new URLSearchParams();
      if (currency !== undefined) q.set("currency", String(currency));
      if (venue !== undefined) q.set("venue", String(venue));
      if (expiry !== undefined) q.set("expiry", String(expiry));
      if (strikes !== undefined) q.set("strikes", String(strikes));
      const qs = q.toString();
      const path = `/api/public/options/chain${qs ? `?${qs}` : ""}`;
      return ok(withProvenance(await fetchJson(path), path));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_hl_positions",
  {
    title: "Hyperliquid tracked positions: the liquidation price map of the large accounts per coin, against the LiqMap model",
    description:
      "Call this when the user asks where Hyperliquid whales would be liquidated, how much tracked notional sits at each price, how the large accounts lean on a coin, or how their liquidation prices compare with the LiqMap model. The universe is every account whose open perpetual positions add up to a large sum, found in the venue's public fill record, together with the largest accounts by equity on its public leaderboard; positions are read on the main dex and on the builder-deployed dexes (markets such as xyz:NVDA), the largest accounts every 5 minutes and the others in turn at the pace the venue's request limit allows (the answer's note gives the measured interval and its day); an account that trades a net $1,000,000 of a single coin between two readings is read at once; the levels are their own liquidation prices bucketed around the mark. hours returns the hourly archive of level totals. Without detail, the bands within 25% of the mark on either side (at least the nearest 30 per side) and at most the newest 168 hours; pass detail \"compact\" for a shorter page (10%, 48 hours) or \"full\" for every band.",
    inputSchema: {
      coin: z.string().trim().regex(/^(?:[A-Za-z0-9]{1,10}:)?[A-Za-z0-9]{1,24}$/).optional().describe("Coin as Hyperliquid names it, e.g. BTC, kPEPE, xyz:NVDA (default BTC; a builder-deployed market carries its dex in front; any case)"),
      hours: z.number().int().min(1).max(720).optional().describe("Hours of archive to return, 1..720 (default 24)"),
      detail: DETAIL,
    },
    annotations: READ_ONLY,
  },
  async ({ coin, hours, detail }: { coin?: string; hours?: number; detail?: Detail }) => {
    try {
      const q = new URLSearchParams();
      if (coin !== undefined) q.set("coin", String(coin));
      if (hours !== undefined) q.set("hours", String(hours));
      const qs = q.toString();
      const path = `/api/public/hyperliquid-positions${qs ? `?${qs}` : ""}`;
      const data = await fetchJson(path);
      if (wantsFull(detail)) return ok(withProvenance(data, path));
      /* 1.1.9: the BTC map grew to some 480 bands when the scan widened on 21 Nov 2026 (about 46,000 characters). The
       * default page keeps, per side, the bands within `pct` of the mark, or the nearest `floor` bands when that is more
       * (the route lists each side nearest first; a small coin whose bands sit far out keeps a page, and a side of
       * `floor` bands or fewer is never cut). Without a mark, the `top` bands with the most notional across both sides,
       * in the route's order. The hourly archive keeps its newest `hoursMax` points (oldest first, so the tail).
       * `largest`, `totals` and `model_comparison` are left whole. */
      const c = wantsCompact(detail);
      const pct = c ? 10 : 25;
      const floor = c ? 12 : 30;
      const top = c ? 24 : 60;
      const hoursMax = c ? 48 : 168;
      return okDetail("get_hl_positions", detail, compact(data, path, (rec, t) => {
        const mark = typeof rec.mark === "number" && rec.mark > 0 ? rec.mark : undefined;
        const bands = { long: list(rec.long), short: list(rec.short) };
        const notional = (b: unknown): number => (isRec(b) && typeof b.notional_usd === "number" ? b.notional_usd : 0);
        let keep: (b: unknown, i: number) => boolean;
        let more: string;
        if (mark !== undefined) {
          keep = (b, i) => {
            if (i < floor) return true;
            if (!isRec(b)) return false;
            const d = typeof b.distance_pct === "number" ? b.distance_pct : typeof b.price === "number" ? (b.price / mark - 1) * 100 : undefined;
            return d !== undefined && Math.abs(d) <= pct;
          };
          more = `bands within ${pct}% of the mark (at least the nearest ${floor}); pass detail "full" for every band`;
        } else {
          const kept = new Set([...bands.long, ...bands.short].sort((a, b) => notional(b) - notional(a)).slice(0, top));
          keep = (b) => kept.has(b);
          more = `the ${top} bands with the most notional; pass detail "full" for every band`;
        }
        for (const side of ["long", "short"] as const) {
          if (!Array.isArray(rec[side])) continue;
          const out = bands[side].filter(keep);
          t.note(side, out.length, bands[side].length, more);
          rec[side] = out;
        }
        const history = list(rec.history);
        if (Array.isArray(rec.history) && history.length > hoursMax) {
          t.note("history", hoursMax, history.length, `the newest ${hoursMax} hours; pass detail "full" for every hour asked`);
          rec.history = history.slice(-hoursMax);
        }
      }));
    } catch (err) {
      return fail(err);
    }
  },
);

/* The Hyperliquid board family (1.1.8, bykaranteli.com pending 2.157 block B, 2026-11-21): the large moves feed and the
 * positions nearest to liquidation. The figures in the text are the web constants of lib/hl-board.ts, which this
 * package cannot import: HL_BOARD_FREE_MIN_USD ($10M, the free line), HL_BOARD_PAID_MIN_USD ($1M, the paid line),
 * HL_BOARD_FREE_API_DELAY_MS (30 minutes, a Free key on the feed), HL_BOARD_WINDOW_MS (24 hours), HL_BOARD_SIZE_STEPS,
 * HL_BOARD_CARDS_MAX (96), HL_RISK_NEAR_PCT and HL_RISK_WIDE_PCT (5 and 10), HL_RISK_STEP_PCT and HL_RISK_SPAN_PCT
 * (1 and 25), HL_RISK_ROWS_MAX (200). The hosted bridge (web lib/mcp-extra-tools.ts) builds the same text from the
 * constants, and its parity test holds the two equal. */
const HL_COIN = z.string().trim().max(40).regex(/^(?:[A-Za-z0-9]{1,10}:)?[A-Za-z0-9]{1,24}$/).optional().describe("One coin as Hyperliquid names it, e.g. BTC, HYPE, xyz:NVDA (a builder-deployed market carries its dex in front; any case). Terminal and above.");
const HL_SIDE = z.enum(["long", "short"]).optional().describe("long or short. Terminal and above.");

server.registerTool(
  "get_hl_whale_moves",
  {
    title: "Hyperliquid large moves: one card per position, its steps, its distance to liquidation and the wallet's behaviour label",
    description:
      "Call this when the user asks what Hyperliquid's largest traders just did, which large positions were opened, added to, cut, closed or flipped in the last 24 hours, how a large position got where it is, or how far it is from liquidation. Returns one card per position whose latest change is worth min_usd or more: the move (kind, time, dollars, size), the wallet's behaviour label (one_sided or two_sided, measured from its own readings, and new_wallet for a young account; an address is never given a name), the open position with its liquidation price and distance_to_liq_pct, or the estimated result once it ended, and the steps of the position so far; totals sum every move of the view, positions_total counts the cards. Stock, index and commodity contracts on the builder-deployed markets are included. Every key reads the moves of $10M and more on one-sided accounts, fresh and complete; moves from $1M, coin, side and accounts are part of Terminal and the plans above it (plan.capped says a filter was asked and not applied). A Free key reads this feed 30 minutes late (plan.delayed_minutes); the page bykaranteli.com/hyperliquid-whales/moves is not delayed. Without limit, the newest 12 cards; pass limit (up to 96) for more. Pass detail \"compact\" for a shorter page or \"full\" for the whole answer.",
    inputSchema: {
      min_usd: z.number().int().min(1000000).max(30000000).optional().describe("Optional. The size line: 1000000, 5000000, 10000000 or 30000000 (default 10000000 on a Free key, 1000000 on Terminal and above; below 10000000 on Terminal and above only)."),
      coin: HL_COIN,
      side: HL_SIDE,
      accounts: z.enum(["one_sided", "new", "all"]).optional().describe("one_sided (default: accounts that hold a direction), new (young wallets) or all. Terminal and above."),
      limit: z.number().int().min(1).max(96).optional().describe("Optional. Cards, newest first (default 12, up to 96)."),
      detail: DETAIL,
    },
    annotations: READ_ONLY,
  },
  async ({ min_usd, coin, side, accounts, limit, detail }: { min_usd?: number; coin?: string; side?: "long" | "short"; accounts?: "one_sided" | "new" | "all"; limit?: number; detail?: Detail }) => {
    try {
      const q = new URLSearchParams();
      if (min_usd !== undefined) q.set("min_usd", String(min_usd));
      if (coin) q.set("coin", coin);
      if (side) q.set("side", side);
      if (accounts) q.set("accounts", accounts);
      const n = limit ?? (wantsFull(detail) ? undefined : wantsCompact(detail) ? 6 : 12);
      if (n !== undefined) q.set("limit", String(n));
      const qs = q.toString();
      const path = `/api/public/hyperliquid-moves${qs ? `?${qs}` : ""}`;
      const data = await fetchJson(path);
      return okDetail("get_hl_whale_moves", detail, compact(data, path, (rec, t) => {
        const cards = list(rec.cards).length;
        const total = typeof rec.positions_total === "number" ? rec.positions_total : cards;
        if (limit === undefined && !wantsFull(detail)) t.note("cards", cards, total, "pass limit up to 96");
      }));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_hl_liquidation_risk",
  {
    title: "Hyperliquid positions near liquidation: the dollars within 5% and 10%, a ladder by distance, the nearest positions",
    description:
      "Call this when the user asks which large Hyperliquid positions are closest to liquidation, how much would be liquidated if the price fell or rose a few percent, or where the large positions' liquidation prices cluster. The distance is the price move, in percent of the price now, that reaches the liquidation price the venue reports (a fall for a long, a rise for a short). Returns totals (the dollars within 5% and 10% per side, positions read), a ladder in steps of 1% out to 25% on each side of the price (notional_usd_large is the part in positions of $10M and more) and rows, nearest first, with size, entry, liquidation price, price now, leverage, account value and the wallet's behaviour label (an address is never given a name). Stock, index and commodity contracts on the builder-deployed markets are included. The totals and the ladder cover every position of $1M and more for every key, and the rows of $10M and more on one-sided accounts are open to every key; the rows from $1M, coin, side and accounts are part of Terminal and the plans above it. Not delayed for any key. Without limit, the nearest 25 rows; pass limit (up to 200) for more. Pass detail \"compact\" for a shorter page or \"full\" for the whole answer.",
    inputSchema: {
      min_usd: z.number().int().min(1000000).max(10000000).optional().describe("Optional. The size line of the rows: 1000000, 5000000 or 10000000 (default 10000000 on a Free key, 1000000 on Terminal and above; below 10000000 on Terminal and above only)."),
      coin: HL_COIN,
      side: HL_SIDE,
      accounts: z.enum(["one_sided", "all"]).optional().describe("one_sided (default: accounts that hold a direction) or all. Terminal and above."),
      limit: z.number().int().min(1).max(200).optional().describe("Optional. Rows, nearest first (default 25, up to 200)."),
      detail: DETAIL,
    },
    annotations: READ_ONLY,
  },
  async ({ min_usd, coin, side, accounts, limit, detail }: { min_usd?: number; coin?: string; side?: "long" | "short"; accounts?: "one_sided" | "all"; limit?: number; detail?: Detail }) => {
    try {
      const q = new URLSearchParams();
      if (min_usd !== undefined) q.set("min_usd", String(min_usd));
      if (coin) q.set("coin", coin);
      if (side) q.set("side", side);
      if (accounts) q.set("accounts", accounts);
      const n = limit ?? (wantsFull(detail) ? undefined : wantsCompact(detail) ? 10 : 25);
      if (n !== undefined) q.set("limit", String(n));
      const qs = q.toString();
      const path = `/api/public/hyperliquid-liquidation-risk${qs ? `?${qs}` : ""}`;
      const data = await fetchJson(path);
      return okDetail("get_hl_liquidation_risk", detail, compact(data, path, (rec, t) => {
        const rows = list(rec.rows).length;
        const total = typeof rec.rows_total === "number" ? rec.rows_total : rows;
        if (limit === undefined && !wantsFull(detail)) t.note("rows", rows, total, "pass limit up to 200");
      }));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_venue_share",
  {
    title: "Venue share: each counted exchange's share of the recorded liquidations and of perpetual open interest",
    description:
      "Call this when the user asks which exchange sees the most liquidations, how that share moved this week or this month, or how perpetual open interest splits between venues. Shares over one, seven or thirty days from ByKaranteli's own hourly liquidation record (counted venues only, each with the day its record started) and the hourly open interest record.",
    inputSchema: {
      days: z.number().int().optional().describe("Window in days: 1, 7 or 30 (default 7)"),
    },
    annotations: READ_ONLY,
  },
  async ({ days }: { days?: number }) => {
    try {
      const q = new URLSearchParams();
      if (days !== undefined) q.set("days", String(days));
      const qs = q.toString();
      const path = `/api/public/venue-share${qs ? `?${qs}` : ""}`;
      return ok(withProvenance(await fetchJson(path), path));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_tradfi_gaps",
  {
    title: "Weekend and overnight gaps: stock, index and commodity perpetuals against the cash close, checkpoint by checkpoint",
    description:
      "Call this when the user asks what a stock, index or commodity perpetual did over the weekend or overnight while the cash market was closed, how far it sat from the last cash close at each checkpoint, how the venues disagreed, and what gap the next open then realised. From ByKaranteli's own ten-minute venue record; window weekend or night; one symbol or the whole board. Without symbol, the first 15 underlyings of the summary and of the latest window; pass symbol, or limit (up to 60) for more.",
    inputSchema: {
      window: z.enum(["weekend", "night"]).optional().describe("weekend (Friday close to Monday open) or night (cash close to next open); default weekend"),
      symbol: z.string().trim().toUpperCase().regex(/^[A-Z0-9.]{1,24}$/).optional().describe("One underlying, e.g. TSLA or XAU (default: the whole board)"),
      limit: z.coerce.number().int().min(1).max(60).optional().describe("Optional. Underlyings without symbol, in the board's order, for the summary and the latest window (default 15, up to 60)."),
    },
    annotations: READ_ONLY,
  },
  async ({ window, symbol, limit }: { window?: string, symbol?: string, limit?: number }) => {
    try {
      const q = new URLSearchParams();
      if (window !== undefined) q.set("window", String(window));
      if (symbol !== undefined) q.set("symbol", String(symbol));
      const qs = q.toString();
      const path = `/api/public/tradfi-gaps${qs ? `?${qs}` : ""}`;
      const data = await fetchJson(path);
      if (symbol !== undefined) return ok(withProvenance(data, path));
      const n = limit ?? 15;
      return ok(compact(data, path, (rec, t) => {
        rec.summary = t.head(rec.summary, n, "summary", "pass symbol for every window of one underlying, or limit up to 60");
        if (isRec(rec.latest)) rec.latest = { ...rec.latest, symbols: t.head(rec.latest.symbols, n, "latest.symbols", "pass symbol for every window of one underlying, or limit up to 60") };
      }, "summary"));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_solana_perps",
  {
    title: "Solana Perps board: open interest, 24h volume and hourly rates across six Solana perpetual venues (Jupiter, Pacifica, Phoenix, GM Trade, Velocity, Bullet)",
    description:
      "Call this when the user asks about perpetuals on Solana as a whole, which Solana perp DEX has the most open interest or volume, a market on Pacifica, Phoenix, GM Trade (GMX on Solana), Velocity (the Drift relaunch) or Bullet (funding, open interest, 24h volume, mark), or how Jupiter compares with the order-book venues. Returns the board read every 10 minutes: per-venue totals (one-sided open interest, both sides on pool venues, 24h volume, market count, median hourly rate, as_of), every market of every venue largest first with instrument type (perpetual, equity, index, commodity, fx), and optional hourly history of one market on any venue but Jupiter (7 days on the Free plan, 30 on Builder and higher plans; Jupiter history is get_jupiter_perps). Without venue, the 30 largest markets; pass venue, or limit (up to 300) for more.",
    inputSchema: {
      venue: z.string().trim().toLowerCase().regex(/^(jupiter|pacifica|phoenix|gmtrade|velocity|bullet)$/).optional().describe("Venue filter: jupiter, pacifica, phoenix, gmtrade, velocity or bullet"),
      /* Passed as typed: Pacifica and Phoenix list mixed-case markets (kBONK, kPEPE, kSHIB) and the route matches the
       symbol case-insensitively, so upper-casing here would only change what the caller sees echoed back. */
      symbol: z.string().trim().regex(/^[A-Za-z0-9_.-]{1,24}$/).optional().describe("Market symbol on the chosen venue (Pacifica when venue is not given) for hourly history, as the board lists it, e.g. SOL, SOL-PERP, SOL-USD, kBONK"),
      history_days: z.number().int().min(1).max(30).optional().describe("Hourly history for the symbol, 1..30 days"),
      limit: z.coerce.number().int().min(1).max(300).optional().describe("Optional. Markets without venue, largest first (default 30)."),
    },
    annotations: READ_ONLY,
  },
  async ({ venue, symbol, history_days, limit }: { venue?: string; symbol?: string; history_days?: number; limit?: number }) => {
    try {
      const q = new URLSearchParams();
      if (venue) q.set("venue", venue);
      if (symbol) q.set("symbol", symbol);
      if (history_days) q.set("days", String(history_days));
      const qs = q.toString();
      const path = `/api/public/solana-perps${qs ? `?${qs}` : ""}`;
      const data = await fetchJson(path);
      if (venue) return ok(withProvenance(data, path));
      return ok(compact(data, path, (rec, t) => {
        rec.markets = t.head(rec.markets, limit ?? 30, "markets", "pass venue for every market of one venue, or limit up to 300");
      }, "markets"));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_coverage",
  {
    title: "Coverage registry: which venues and data types we collect, how, and how fresh",
    description:
      "Call this when the user asks which exchanges sit behind a ByKaranteli number, whether a feed is complete or sampled, since when a venue is collected, or how fresh the data is. Returns the live coverage registry: liquidation feeds per venue with kind and last record, snapshot feeds per venue and market, funding arbitrage legs, positioning sources, whale tape, spot minutes and the Hyperliquid whale scan with freshness. snapshots[].country is the jurisdiction only when the venue states one; it is null for most venues, so do not read null as unknown risk. By default the first 30 snapshot feeds, English notes only and no per-venue matrix cells; pass detail \"full\" for the full registry. Pass detail \"compact\" for a shorter page or \"full\" for the whole answer.",
    inputSchema: {
      detail: DETAIL,
    },
    annotations: READ_ONLY,
  },
  async ({ detail }: { detail?: Detail }) => {
    try {
      const path = "/api/public/coverage";
      const data = await fetchJson(path);
      if (wantsFull(detail)) return ok(withProvenance(data, path));
      const more = 'pass detail \"full\" for the full registry';
      return okDetail("get_coverage", detail, compact(data, path, (rec, t) => {
        const c = wantsCompact(detail);
        rec.snapshots = t.head(rec.snapshots, c ? 8 : 30, "snapshots", more);
        if (c) {
          rec.orderbook_depth = t.head(rec.orderbook_depth, 8, "orderbook_depth", more);
          rec.funding_arbitrage = t.head(rec.funding_arbitrage, 10, "funding_arbitrage", more);
        }
        const liq = list(rec.liquidations);
        let translated = 0;
        rec.liquidations = liq.map((r) => {
          if (!isRec(r)) return r;
          /* note_en stays; the zh, ru and ko notes translate it for the site's other locales. */
          const { note_zh, note_ru, note_ko, ...rest } = r;
          if (note_zh !== undefined || note_ru !== undefined || note_ko !== undefined) translated += 1;
          return rest;
        });
        t.note("liquidations[].note_zh, note_ru, note_ko", 0, translated, more);
        if (isRec(rec.matrix) && isRec(rec.matrix.cells)) {
          const products = Object.keys(rec.matrix.cells).length;
          rec.matrix = { ...rec.matrix, cells: {} };
          t.note("matrix.cells", 0, products, `${more}; matrix.products already lists each product's venues`);
        }
      }));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_orderbook_depth",
  {
    title: "Spot order book depth: walls and 2% depth from every spot venue on the coverage page",
    description:
      "Call this when the user asks where the bid or ask walls are, how deep the spot order book is, whether buyers or sellers have more resting orders near price, or for an order book heatmap. Returns the books of every spot venue with a public book that the coverage page lists, binned into 0.1% buckets within 20% of mid (USD notional), the largest walls with venue split, 2% depth and book reach per venue, and optionally the summed 5-minute history; coins: BTC, ETH, SOL, XRP, DOGE, ADA, LINK, AVAX, LTC, BNB. Books whose size is not corroborated are recorded and returned per venue with in_aggregate false (listed in held_out) but not summed into the walls, 2% depth or history.",
    inputSchema: {
      symbol: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,12}$/).optional().describe("One coin, e.g. BTC (default BTC)"),
      hours: z.number().int().min(1).max(24).optional().describe("Include the summed 5-minute history for this many hours"),
    },
    annotations: READ_ONLY,
  },
  async ({ symbol, hours }: { symbol?: string; hours?: number }) => {
    try {
      const params = new URLSearchParams();
      if (symbol) params.set("symbol", symbol);
      if (hours) params.set("hours", String(hours));
      const qs = params.toString();
      const path = `/api/public/orderbook${qs ? `?${qs}` : ""}`;
      return ok(withProvenance(await fetchJson(path), path));
    } catch (err) {
      return fail(err);
    }
  },
);

/* API contract values the account and series tools use (0.31.0). They mirror the web registries (series metrics,
 * recipe fields, operators, channels and limits); the web test mcp-extra-tools.test.ts fails when they drift, and
 * GET /api/series/metrics lists the metrics with their units and floors at runtime. */
const SERIES_METRIC_KEYS = ["price", "volume", "cvd_perp", "cvd_spot", "oi", "funding", "funding_agg", "liquidations", "long_short", "top_traders", "rsi", "premium", "etf_flow", "borrow", "whale_net"];
const SERIES_METRICS: Record<string, true> = Object.fromEntries(SERIES_METRIC_KEYS.map((k) => [k, true]));
const SERIES_PERIODS = ["1m", "3m", "5m", "10m", "15m", "30m", "1h", "2h", "4h", "6h", "8h", "12h", "1d", "3d", "1w", "1M"] as const;
type SeriesPeriod = (typeof SERIES_PERIODS)[number];
const PERIOD_MS: Record<SeriesPeriod, number> = { "1m": 60_000, "3m": 180_000, "5m": 300_000, "10m": 600_000, "15m": 900_000, "30m": 1_800_000, "1h": 3_600_000, "2h": 7_200_000, "4h": 14_400_000, "6h": 21_600_000, "8h": 28_800_000, "12h": 43_200_000, "1d": 86_400_000, "3d": 259_200_000, "1w": 604_800_000, "1M": 2_592_000_000 };
const SERIES_MEMBER_BAR_LIMIT = 5000;
/* The public depth of /api/series (web lib/series/limits.ts SERIES_ANON_BAR_LIMIT): the window a plan without member
 * depth may page back through with `to`; an older `to` answers 403 history_member_only (web route, 2026-10-20). */
const SERIES_ANON_BAR_LIMIT = 300;
const RECIPE_FIELD_KEYS = ["mark_price", "pressure_score", "funding_rate_pct", "oi24h_pct", "basis_pct", "price_change_24h_pct", "liq_cluster_distance_pct", "usdt_peg_min_usd", "usdc_peg_min_usd", "liq_1h_usd", "rsi_4h", "ls_ratio_global", "book_imbalance_2pct_pct", "withdrawal_paused_venues", "max_leverage_min", "borrow_apr_pct", "hl_whale_long_share_pct"] as const;
const RECIPE_OPS: string[] = [">=", ">", "<=", "<", "=="];
const RECIPE_CHANNELS = ["telegram", "email", "push", "webhook"] as const;
const RECIPE_LIMITS = { MAX_CONDITIONS: 6, MAX_SYMBOLS: 20, NAME_MAX: 64 } as const;
const ALERT_TEXT_MAX_CHARS = 500;

/* GET a market route with provenance, and extra fields the tool adds (get_series' requested window). */
async function tool(path: string, extra?: Record<string, unknown>): Promise<ToolResult> {
  try {
    const data = withProvenance(await fetchJson(path), path);
    return ok(extra && data && typeof data === "object" && !Array.isArray(data) ? { ...(data as Record<string, unknown>), ...extra } : data);
  } catch (err) {
    return fail(err);
  }
}

/* Account tools (0.31.0): they read and change the caller's own alert recipes and watchlists through the member
 * routes, which take the account key (the key's refusals, the plan's rate and monthly quota, a per-key write cap and
 * an audit row per write are enforced there). Annotations tell the client which tools change something; the market
 * data tools stay read-only and open-world. The hosted endpoint carries the same tools in
 * web/src/lib/mcp-extra-tools.ts until it installs this version; the web test mcp-extra-tools.test.ts compares the
 * two definitions (names, titles, descriptions, input schemas, annotations). */
type Annotations = { readOnlyHint: boolean; openWorldHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean };
const ACCOUNT_READ: Annotations = { readOnlyHint: true, openWorldHint: false };
const ACCOUNT_WRITE: Annotations = { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: false };
const ACCOUNT_WRITE_IDEMPOTENT: Annotations = { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: true };
const ACCOUNT_DELETE: Annotations = { readOnlyHint: false, openWorldHint: false, destructiveHint: true, idempotentHint: true };

const errorResult = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });
const okResult = (data: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(data) }] });
const KEY_NEEDED = "This tool reads or changes your own account, so it needs your account key (x-api-key: bk_... or Authorization: Bearer bk_...). Free key: https://bykaranteli.com/dashboard/api";

/* One call to a member route with the caller's key. The route's own error (limit reached, unknown id, rate) is passed
 * through as the tool error so the model can say what happened. */
async function account(method: "GET" | "POST" | "DELETE" | "PATCH", path: string, body?: unknown): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; result: ToolResult }> {
  const authorization = authorizationFor();
  if (!authorization) return { ok: false, result: errorResult(KEY_NEEDED) };
  try {
    const res = await fetch(`${BASE_URL}${path}`, {
      method,
      headers: {
        accept: "application/json",
        "user-agent": USER_AGENT,
        ...extraHeaders(),
        authorization,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await res.text();
    let data: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
    } catch {
      // non-JSON body: the status line below still says what happened
    }
    if (!res.ok) {
      const reason = typeof data.message === "string" ? data.message : typeof data.error === "string" ? data.error : text.replace(/\s+/g, " ").slice(0, 300);
      return { ok: false, result: errorResult(`${method} ${path.split("?")[0]} returned HTTP ${res.status}: ${reason}`) };
    }
    return { ok: true, data };
  } catch (err) {
    return { ok: false, result: errorResult(`Failed: ${err instanceof Error ? err.message : String(err)}`) };
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function seriesSymbol(raw: unknown): string | null {
  const s = (typeof raw === "string" && raw.trim() ? raw : "BTCUSDT").trim().toUpperCase().replace(/[\s/_-]+/g, "");
  const expanded = s.endsWith("USDT") ? s : `${s}USDT`;
  return /^[A-Z0-9]{5,20}$/.test(expanded) ? expanded : null;
}

type WatchlistRow = { id: string; name: string; itemCount?: number };
/* The list a symbol goes to: the one named, else "default", else the only list the account has. */
async function resolveWatchlist(watchlistId: unknown): Promise<{ ok: true; list: WatchlistRow } | { ok: false; result: ToolResult }> {
  const lists = await account("GET", "/api/member/watchlists");
  if (!lists.ok) return lists;
  const rows = (Array.isArray(lists.data.watchlists) ? lists.data.watchlists : []) as WatchlistRow[];
  if (typeof watchlistId === "string" && watchlistId.trim()) {
    const hit = rows.find((w) => w.id === watchlistId.trim());
    return hit ? { ok: true, list: hit } : { ok: false, result: errorResult(`No watchlist with id ${watchlistId.trim()} on this account. Lists: ${rows.map((w) => `${w.name} (${w.id})`).join(", ") || "none"}.`) };
  }
  const pick = rows.find((w) => w.name === "default") ?? (rows.length === 1 ? rows[0] : undefined);
  if (pick) return { ok: true, list: pick };
  return {
    ok: false,
    result: errorResult(rows.length === 0
      ? "This account has no watchlist yet. Open https://bykaranteli.com/dashboard/watchlist once to create the default list, then call again."
      : `Pass watchlist_id: this account has ${rows.length} lists: ${rows.map((w) => `${w.name} (${w.id})`).join(", ")}.`),
  };
}

/* ---- 0.31.0: recorded series, alert text, alert recipes, watchlists ---- */

server.registerTool("get_series", {
  title: "Recorded series: bars or points of one metric for one perpetual (price, OI, funding, CVD, liquidations, long/short, RSI and more)",
  description: `Call this when the user wants the history of one recorded metric for one perpetual as a time series: price candles, volume, perp or spot CVD, open interest, funding (one venue, or OI-weighted across every venue as funding_agg), liquidations, long/short ratios, RSI, the Coinbase premium, US spot ETF flows, borrow rates or Hyperliquid whale net flow, for charting, backtesting or "what did X do over the last N days". Returns the /api/series answer (points as [t, v], or [t, o, h, l, c, v] for price, with unit, kind, source and source_kind, the bars served and whether member depth applied) plus provenance. metric is one of: ${SERIES_METRIC_KEYS.join(", ")} (unit, finest period and venue support of each: https://bykaranteli.com/api/series/metrics). The Free plan gets public depth: fewer bars and no bars under 15 minutes (1m, 3m, 5m, 10m); Builder and higher plans get member depth; the bar limits are in the same list. The answer names the venue it was read from (venue) and every venue a market-wide series sums (venues). Without from or limit, the newest 300 bars; pass limit for more of the newest bars, or from and to (ISO) for a window. The public window is the newest ${SERIES_ANON_BAR_LIMIT} bars of the period: a to before it needs member depth (Builder and higher plans) and answers 403 history_member_only otherwise, except daily and coarser price bars, which stay open to every plan.`,
  inputSchema: {
    metric: z.string().describe("string, metric key, e.g. price, oi, funding, liquidations (list: /api/series/metrics)"),
    symbol: z.string().optional().describe("string, optional Binance USDT-M perp or coin, e.g. BTCUSDT or BTC (default BTCUSDT)"),
    period: z.enum(SERIES_PERIODS).optional().describe(`string, optional bar period: ${SERIES_PERIODS.join(" | ")} (default 1h; each metric has a finest period)`),
    venue: z.string().optional().describe("string, optional venue id for price, oi, funding or borrow, e.g. okx (default binance)"),
    from: z.string().optional().describe("string, optional ISO start, e.g. 2026-09-01T00:00:00Z"),
    to: z.string().optional().describe(`string, optional ISO end (default now); a to before the newest ${SERIES_ANON_BAR_LIMIT} bars of the period needs member depth, except daily and coarser price bars`),
    limit: z.number().optional().describe(`number, optional newest bars, 10..${SERIES_MEMBER_BAR_LIMIT}; the plan's depth caps it (default 300 without from)`),
  },
  annotations: READ_ONLY,
}, async (args: Record<string, unknown> = {}) => {
  const metric = typeof args.metric === "string" ? args.metric.trim().toLowerCase() : "";
  if (!Object.hasOwn(SERIES_METRICS, metric)) return errorResult(`Invalid input: metric must be one of ${SERIES_METRIC_KEYS.join(", ")}.`);
  const symbol = seriesSymbol(args.symbol);
  if (!symbol) return errorResult("Invalid input: symbol looks like BTCUSDT or BTC.");
  const period = (typeof args.period === "string" && (SERIES_PERIODS as readonly string[]).includes(args.period) ? args.period : "1h") as SeriesPeriod;
  const to = typeof args.to === "string" && args.to.trim() ? new Date(args.to) : null;
  const from = typeof args.from === "string" && args.from.trim() ? new Date(args.from) : null;
  if ((to && Number.isNaN(to.getTime())) || (from && Number.isNaN(from.getTime()))) return errorResult("Invalid input: from and to are ISO dates, e.g. 2026-09-01T00:00:00Z.");
  const end = to ?? new Date();
  if (from && from.getTime() >= end.getTime()) return errorResult("Invalid input: from must be before to.");
  let limit = typeof args.limit === "number" && Number.isFinite(args.limit) && args.limit > 0 ? Math.floor(args.limit) : undefined;
  const bars = from ? Math.ceil((end.getTime() - from.getTime()) / PERIOD_MS[period]) : undefined;
  if (bars !== undefined) limit = Math.min(limit ?? bars, bars);
  /* 0.35.1: the newest 300 bars when neither from nor limit is given (the route gives members 1000 by default). */
  if (limit === undefined) limit = 300;
  if (limit !== undefined) limit = Math.max(10, Math.min(SERIES_MEMBER_BAR_LIMIT, limit));
  const q = new URLSearchParams({ metric, symbol, period });
  if (limit !== undefined) q.set("limit", String(limit));
  if (to) q.set("to", to.toISOString());
  if (typeof args.venue === "string" && /^[a-z0-9]{2,20}$/i.test(args.venue.trim())) q.set("venue", args.venue.trim().toLowerCase());
  /* The route answers the newest `limit` bars up to `to`; `requested` lets the caller compare with the bars served. */
  return tool(`/api/series?${q.toString()}`, from ? { requested: { from: from.toISOString(), to: end.toISOString(), bars } } : undefined);
});

server.registerTool("parse_alert_text", {
  title: "Alert text to an alert recipe: turn a sentence like \"BTC funding above 0.05%\" into the recipe it describes",
  description: `Call this when the user describes an alert in words ("tell me when ETH drops 5% in a day", "BTC funding above 5 bps", "liquidations over $20M in an hour") and you want the exact recipe before creating it. Rule based, nothing is saved: returns recipe (name, scope, symbols, conditions of field, op, value, cooldownHours, channels) or null, confidence 0..1, a one-line summary to confirm with the user, and unresolved (what the text left open or what was assumed; timing words are not part of a recipe). A threshold the text does not state is never invented. English and tickers; at most ${ALERT_TEXT_MAX_CHARS} characters. Pass the returned conditions, scope, symbols and channels to create_alert_recipe once the user agrees.`,
  inputSchema: {
    text: z.string().describe("string, the alert in plain English, e.g. \"SOL funding below -0.01% or OI up 10%\""),
  },
  annotations: ACCOUNT_READ,
}, async (args: Record<string, unknown> = {}) => {
  const text = typeof args.text === "string" ? args.text.trim() : "";
  if (!text) return errorResult("Invalid input: text is required, e.g. \"BTC funding above 0.05%\".");
  if (text.length > ALERT_TEXT_MAX_CHARS) return errorResult(`Invalid input: at most ${ALERT_TEXT_MAX_CHARS} characters.`);
  const r = await account("POST", "/api/member/alert-recipes/parse", { text });
  return r.ok ? okResult(r.data) : r.result;
});

server.registerTool("list_alert_recipes", {
  title: "Your alert recipes: every alert on your account with its conditions, scope, channels and when it last fired",
  description: "Call this when the user asks which alerts they have, whether an alert fired, or before deleting or changing one. Returns the account's alert recipes (id, name, scope, symbols, conditions, cooldown in hours, enabled, last fired, fire count, channels, reachable: whether a delivery channel is set up for it) and channels_available (the delivery channels the account has connected). Needs a signed-in account (OAuth sign-in or account key); reads nothing but this account.",
  inputSchema: {},
  annotations: ACCOUNT_READ,
}, async () => {
  const r = await account("GET", "/api/member/alert-recipes");
  return r.ok ? okResult({ ...r.data, page: "https://bykaranteli.com/dashboard/alerts" }) : r.result;
});

server.registerTool("create_alert_recipe", {
  title: "Create an alert recipe (writes to your account)",
  description: `Call this when the user asks to be alerted when a metric crosses a threshold and has agreed to the exact condition (parse_alert_text turns their words into one). Saves an alert recipe on the account: it fires when every condition holds, delivers by Telegram first with email as fallback unless channels says otherwise, and waits cooldown_hours before it fires again for the same symbol. field is one of: ${RECIPE_FIELD_KEYS.join(", ")}; op is one of ${RECIPE_OPS.join(" ")}; percent fields take percent values (0.05 means 0.05%). Pass field, op and threshold for one condition, or conditions for up to ${RECIPE_LIMITS.MAX_CONDITIONS}. scope: watchlist (default), any, or symbols with symbols. The plan sets how many recipes an account keeps; past it the tool answers with the limit. Writes are rate limited per connection (sign-in or key) and each one is recorded on the account.`,
  inputSchema: {
    field: z.string().optional().describe("string, one condition's metric, e.g. funding_rate_pct"),
    op: z.enum(RECIPE_OPS as [string, ...string[]]).optional().describe(`string, one condition's comparison: ${RECIPE_OPS.join(" | ")}`),
    threshold: z.number().optional().describe("number, one condition's threshold, e.g. 0.05"),
    conditions: z.array(z.object({ field: z.string(), op: z.enum(RECIPE_OPS as [string, ...string[]]), value: z.number() })).optional().describe(`array, optional up to ${RECIPE_LIMITS.MAX_CONDITIONS} conditions {field, op, value}, all must hold (instead of field, op, threshold)`),
    scope: z.enum(["watchlist", "any", "symbols"]).optional().describe("string, optional: watchlist (default), any, symbols"),
    symbols: z.array(z.string()).optional().describe(`array, optional up to ${RECIPE_LIMITS.MAX_SYMBOLS} symbols, e.g. [\"BTCUSDT\", \"ETH\"]; implies scope symbols`),
    channels: z.array(z.enum(RECIPE_CHANNELS)).optional().describe(`array, optional delivery channels: ${RECIPE_CHANNELS.join(" | ")}; empty means Telegram first, email as fallback`),
    cooldown_hours: z.number().optional().describe("number, optional 1..168 hours before it fires again (default 24)"),
    name: z.string().optional().describe("string, optional name; default describes the condition"),
  },
  annotations: ACCOUNT_WRITE,
}, async (args: Record<string, unknown> = {}) => {
  const rawConds = Array.isArray(args.conditions) && args.conditions.length > 0
    ? args.conditions
    : args.field !== undefined || args.threshold !== undefined
      ? [{ field: args.field, op: args.op, value: args.threshold }]
      : [];
  if (rawConds.length === 0) return errorResult("Invalid input: pass field, op and threshold, or conditions.");
  if (rawConds.length > RECIPE_LIMITS.MAX_CONDITIONS) return errorResult(`Invalid input: at most ${RECIPE_LIMITS.MAX_CONDITIONS} conditions.`);
  const conditions: Array<{ field: string; op: string; value: number }> = [];
  for (const c of rawConds as Array<Record<string, unknown>>) {
    const field = typeof c?.field === "string" ? c.field.trim() : "";
    const op = typeof c?.op === "string" ? c.op.trim() : "";
    const value = typeof c?.value === "number" ? c.value : Number.NaN;
    if (!RECIPE_FIELD_KEYS.includes(field as (typeof RECIPE_FIELD_KEYS)[number])) return errorResult(`Invalid input: field "${field}" is not one of ${RECIPE_FIELD_KEYS.join(", ")}.`);
    if (!(RECIPE_OPS as readonly string[]).includes(op)) return errorResult(`Invalid input: op must be one of ${RECIPE_OPS.join(" ")}.`);
    if (!Number.isFinite(value)) return errorResult(`Invalid input: the threshold of ${field} must be a number.`);
    conditions.push({ field, op, value });
  }
  const symbolsIn = Array.isArray(args.symbols) ? args.symbols : [];
  if (symbolsIn.length > RECIPE_LIMITS.MAX_SYMBOLS) return errorResult(`Invalid input: at most ${RECIPE_LIMITS.MAX_SYMBOLS} symbols.`);
  const symbols: string[] = [];
  for (const raw of symbolsIn) {
    const sym = seriesSymbol(raw);
    if (!sym || typeof raw !== "string") return errorResult(`Invalid input: "${String(raw)}" is not a symbol like BTCUSDT or BTC.`);
    if (!symbols.includes(sym)) symbols.push(sym);
  }
  const scope = args.scope === "any" || args.scope === "watchlist" || args.scope === "symbols" ? args.scope : symbols.length > 0 ? "symbols" : "watchlist";
  if (scope === "symbols" && symbols.length === 0) return errorResult("Invalid input: scope symbols needs symbols.");
  const channels = Array.isArray(args.channels) ? args.channels.filter((c): c is string => typeof c === "string") : [];
  if (channels.some((c) => !(RECIPE_CHANNELS as readonly string[]).includes(c))) return errorResult(`Invalid input: channels are ${RECIPE_CHANNELS.join(", ")}.`);
  const cooldownHours = typeof args.cooldown_hours === "number" && Number.isFinite(args.cooldown_hours) ? Math.max(1, Math.min(168, Math.round(args.cooldown_hours))) : 24;
  const fallbackName = `${scope === "symbols" ? `${symbols.slice(0, 3).map((x) => x.replace(/USDT$/, "")).join(", ")} · ` : ""}${conditions.map((c) => `${c.field} ${c.op} ${c.value}`).join(" and ")}`;
  const name = (typeof args.name === "string" && args.name.trim() ? args.name.trim() : fallbackName).slice(0, RECIPE_LIMITS.NAME_MAX);
  const body = { name, scope, symbols: scope === "symbols" ? symbols : [], conditions, cooldownHours, channels: [...new Set(channels)], enabled: true };
  const r = await account("POST", "/api/member/alert-recipes", body);
  return r.ok ? okResult({ ok: true, id: r.data.id, recipe: body, page: "https://bykaranteli.com/dashboard/alerts" }) : r.result;
});

server.registerTool("delete_alert_recipe", {
  title: "Delete one of your alert recipes (writes to your account)",
  description: "Call this when the user asks to remove an alert. Deletes the alert recipe with this id from the account (list_alert_recipes shows the ids); an id that is not one of the account's recipes changes nothing and says so. Writes are rate limited per connection (sign-in or key) and each one is recorded on the account.",
  inputSchema: {
    id: z.string().describe("string, the recipe id from list_alert_recipes"),
  },
  annotations: ACCOUNT_DELETE,
}, async (args: Record<string, unknown> = {}) => {
  const id = typeof args.id === "string" ? args.id.trim() : "";
  if (!UUID_RE.test(id)) return errorResult("Invalid input: id is a recipe id from list_alert_recipes.");
  const r = await account("DELETE", `/api/member/alert-recipes/${id}`);
  if (!r.ok) return r.result;
  if (r.data.deleted === 0) return errorResult(`No alert recipe with id ${id} on this account; list_alert_recipes shows the ids.`);
  return okResult({ ok: true, id, deleted: true });
});

server.registerTool("list_watchlists", {
  title: "Your watchlists and the symbols on each",
  description: "Call this when the user asks what is on their watchlist, which lists they have, or before adding or removing a symbol. Returns the account's watchlists (id, name, symbol count) and, unless include_symbols is false, the symbols on each list in order. Needs a signed-in account (OAuth sign-in or account key); reads nothing but this account.",
  inputSchema: {
    include_symbols: z.boolean().optional().describe("boolean, optional: include each list's symbols (default true)"),
  },
  annotations: ACCOUNT_READ,
}, async (args: Record<string, unknown> = {}) => {
  const lists = await account("GET", "/api/member/watchlists");
  if (!lists.ok) return lists.result;
  const rows = (Array.isArray(lists.data.watchlists) ? lists.data.watchlists : []) as WatchlistRow[];
  if (args.include_symbols === false) return okResult({ watchlists: rows, page: "https://bykaranteli.com/dashboard/watchlist" });
  const out: Array<WatchlistRow & { symbols?: string[] }> = [];
  for (const w of rows.slice(0, 20)) {
    const items = await account("GET", `/api/member/watchlists/${encodeURIComponent(w.id)}/items`);
    if (!items.ok) return items.result;
    out.push({ ...w, symbols: Array.isArray(items.data.symbols) ? (items.data.symbols as string[]) : [] });
  }
  return okResult({ watchlists: out, page: "https://bykaranteli.com/dashboard/watchlist" });
});

server.registerTool("add_watchlist_symbol", {
  title: "Add a symbol to your watchlist (writes to your account)",
  description: "Call this when the user asks to watch, follow or add a coin to their watchlist. Adds the symbol to the list named by watchlist_id, else to the default list (or the only list the account has); a symbol already on the list stays once. Returns the list's symbols after the change. Writes are rate limited per connection (sign-in or key) and each one is recorded on the account.",
  inputSchema: {
    symbol: z.string().describe("string, a Binance USDT-M perp or coin, e.g. SOLUSDT or SOL"),
    watchlist_id: z.string().optional().describe("string, optional list id from list_watchlists (default: the default list)"),
  },
  annotations: ACCOUNT_WRITE_IDEMPOTENT,
}, async (args: Record<string, unknown> = {}) => {
  const symbol = typeof args.symbol === "string" ? args.symbol.trim() : "";
  if (!symbol || symbol.length > 30) return errorResult("Invalid input: symbol looks like SOLUSDT or SOL.");
  const list = await resolveWatchlist(args.watchlist_id);
  if (!list.ok) return list.result;
  const r = await account("POST", `/api/member/watchlists/${encodeURIComponent(list.list.id)}/items`, { symbol });
  if (!r.ok) return r.result;
  return okResult({ ...r.data, watchlist: { id: list.list.id, name: list.list.name }, note: r.data.created === false ? "Already on this list." : undefined });
});

server.registerTool("remove_watchlist_symbol", {
  title: "Remove a symbol from your watchlist (writes to your account)",
  description: "Call this when the user asks to stop watching a coin or remove it from their watchlist. Removes the symbol from the list named by watchlist_id, else from the default list (or the only list the account has); a symbol that is not on the list changes nothing. Returns the list's symbols after the change. Writes are rate limited per connection (sign-in or key) and each one is recorded on the account.",
  inputSchema: {
    symbol: z.string().describe("string, the symbol to remove, e.g. SOLUSDT or SOL"),
    watchlist_id: z.string().optional().describe("string, optional list id from list_watchlists (default: the default list)"),
  },
  annotations: ACCOUNT_DELETE,
}, async (args: Record<string, unknown> = {}) => {
  const symbol = typeof args.symbol === "string" ? args.symbol.trim() : "";
  if (!symbol || symbol.length > 30) return errorResult("Invalid input: symbol looks like SOLUSDT or SOL.");
  const list = await resolveWatchlist(args.watchlist_id);
  if (!list.ok) return list.result;
  const r = await account("DELETE", `/api/member/watchlists/${encodeURIComponent(list.list.id)}/items?symbol=${encodeURIComponent(symbol)}`);
  if (!r.ok) return r.result;
  return okResult({ ...r.data, watchlist: { id: list.list.id, name: list.list.name }, note: r.data.deleted === false ? "Was not on this list." : undefined });
});

/* Hyperliquid address tracking (Terminal feature, 2026-09-30): the member routes /api/member/hl-addresses take the
 * account key like the alert and watchlist routes. */
const HL_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const TRACKED_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/* The alert picks of the Hyperliquid board (1.1.10): the channels and the kinds of move of a followed address, as the
 * member routes accept them (web lib/hl-alerts.ts HL_ALERT_CHANNELS, HL_ALERT_KINDS). */
const HL_ALERT_CHANNELS = ["telegram", "push", "email"] as const;
const HL_ALERT_KINDS = ["opens", "adds", "cuts", "closes"] as const;
/* A list input as the known values, once each, or null when it names anything else. */
function hlAlertList<T extends string>(raw: unknown, all: readonly T[]): T[] | null {
  if (!Array.isArray(raw)) return null;
  if (raw.some((v) => typeof v !== "string" || !(all as readonly string[]).includes(v))) return null;
  return all.filter((v) => raw.includes(v));
}
/* The kinds and channels add_tracked_address was given, as the PATCH body (null when neither was), or what is wrong. */
function hlAlertSettings(kindsIn: unknown, channelsIn: unknown): { ok: true; body: { kinds?: string[]; channels?: string[] } | null } | { ok: false; error: string } {
  const body: { kinds?: string[]; channels?: string[] } = {};
  if (kindsIn !== undefined) {
    const kinds = hlAlertList(kindsIn, HL_ALERT_KINDS);
    if (!kinds || kinds.length === 0) return { ok: false, error: `Invalid input: kinds names at least one of ${HL_ALERT_KINDS.join(", ")}.` };
    body.kinds = kinds;
  }
  if (channelsIn !== undefined) {
    const channels = hlAlertList(channelsIn, HL_ALERT_CHANNELS);
    if (!channels || channels.length === 0) return { ok: false, error: `Invalid input: channels names at least one of ${HL_ALERT_CHANNELS.join(", ")}.` };
    body.channels = channels;
  }
  return { ok: true, body: body.kinds || body.channels ? body : null };
}

server.registerTool("list_tracked_addresses", {
  title: "List the Hyperliquid addresses you follow (reads your account)",
  description: "Call this when the user asks which Hyperliquid addresses they follow, or what those addresses hold right now. Returns every followed address with its label, the positions last seen on it and the plan's address limit; following addresses is part of Terminal and the plans above it. Each address also carries alerts: kinds (the moves it tells about; empty means every kind) and channels (where it goes; empty means none was picked, so Telegram first and email when no Telegram message went out).",
  inputSchema: {},
  annotations: ACCOUNT_READ,
}, async () => {
  const r = await account("GET", "/api/member/hl-addresses");
  if (!r.ok) return r.result;
  return okResult(r.data);
});

server.registerTool("add_tracked_address", {
  title: "Follow a Hyperliquid address for position alerts (writes to your account)",
  description: "Call this when the user asks to follow, track or get alerts for a Hyperliquid address (0x followed by 40 hex characters), or to change which moves of an address they follow alert them and where. Every later position change of the address (opened, closed, increased, reduced, flipped) reaches the user's alert channels; the first sight is the baseline and sends nothing. kinds narrows the alert to opens, adds, cuts or closes (a flip counts as an open and as a close) and channels picks telegram, push or email; on an address already followed the same call changes its kinds and channels and keeps the follow. Messages are in English; a channel the account has not connected stays silent (connect Telegram or the phone at https://bykaranteli.com/dashboard/settings). Counted against the plan's address limit; the route answers terminal_required or limit_reached when it cannot add.",
  inputSchema: {
    address: z.string().describe("string, 0x followed by 40 hex characters"),
    label: z.string().optional().describe("string, optional name for the address, up to 40 characters"),
    kinds: z.array(z.enum(HL_ALERT_KINDS)).optional().describe("array, optional: the kinds of move the alert tells, one or more of opens, adds, cuts, closes (default: every kind)"),
    channels: z.array(z.enum(HL_ALERT_CHANNELS)).optional().describe("array, optional: where the alert goes, one or more of telegram, push (the phone app or a browser with notifications on), email (default: Telegram when connected, the phone when registered, email where no Telegram message can go)"),
  },
  annotations: ACCOUNT_WRITE_IDEMPOTENT,
}, async (args: Record<string, unknown> = {}) => {
  const address = typeof args.address === "string" ? args.address.trim().toLowerCase() : "";
  if (!HL_ADDRESS_RE.test(address)) return errorResult("Invalid input: address is 0x followed by 40 hex characters.");
  const label = typeof args.label === "string" ? args.label.trim().slice(0, 40) : undefined;
  const alerts = hlAlertSettings(args.kinds, args.channels);
  if (!alerts.ok) return errorResult(alerts.error);
  const r = await account("POST", "/api/member/hl-addresses", { address, ...(label ? { label } : {}) });
  if (!r.ok) return r.result;
  if (!alerts.body) return okResult(r.data);
  /* The follow exists (new or already there): its alert settings go through the follow's own route. */
  const id = typeof r.data.id === "string" ? r.data.id : "";
  if (!TRACKED_ID_RE.test(id)) return errorResult(`The address is followed, but its alert settings were not changed: the answer carried no follow id. list_tracked_addresses shows it.`);
  const p = await account("PATCH", `/api/member/hl-addresses/${encodeURIComponent(id)}`, alerts.body);
  if (!p.ok) return errorResult(`The address is followed (id ${id}), but its alert settings were not changed: ${p.result.content[0]?.text ?? "unknown error"}`);
  return okResult({ ...r.data, alerts: { kinds: p.data.kinds, channels: p.data.channels } });
});

server.registerTool("remove_tracked_address", {
  title: "Stop following a Hyperliquid address (writes to your account)",
  description: "Call this when the user asks to stop following or tracking a Hyperliquid address. Takes the id from list_tracked_addresses; the address's alerts stop, its recorded events stay.",
  inputSchema: {
    id: z.string().describe("string, the id from list_tracked_addresses"),
  },
  annotations: ACCOUNT_DELETE,
}, async (args: Record<string, unknown> = {}) => {
  const id = typeof args.id === "string" ? args.id.trim() : "";
  if (!TRACKED_ID_RE.test(id)) return errorResult("Invalid input: id is the value list_tracked_addresses returns.");
  const r = await account("DELETE", `/api/member/hl-addresses/${encodeURIComponent(id)}`);
  if (!r.ok) return r.result;
  return okResult(r.data);
});

/* Alerts on views of the Hyperliquid large moves feed (1.1.10, bykaranteli.com pending 2.157 block C, 2026-11-22): the
 * member routes /api/member/hl-view-alerts take the account key like the address routes. The figures in the text are
 * web constants this package cannot import: HL_VIEW_ALERTS_MAX (10 alerts an account) and HL_BOARD_SIZE_STEPS (the
 * size lines); the hosted bridge builds the same text from them and its parity test holds the two equal. */
const HL_VIEW_ACCOUNTS = ["one_sided", "new", "all"] as const;
const HL_VIEW_SIZE_LINES = [1000000, 5000000, 10000000, 30000000] as const;
const HL_VIEW_COIN_RE = /^(?:[A-Za-z0-9]{1,10}:)?[A-Za-z0-9]{1,20}$/;

server.registerTool("list_hl_view_alerts", {
  title: "List your alerts on views of the Hyperliquid large moves feed (reads your account)",
  description: "Call this when the user asks which alerts they have on large Hyperliquid moves, or before changing or removing one. Returns each alert that is on (id, accounts, coin, side, min_usd, channels, created_at, last_alert_at, fire_count) and the plan's limit; a view is the accounts the feed shows (one_sided, new or all), one coin or every coin (coin null) and one side or both (side null). Alerts on views are part of Terminal and the plans above it: on a Free account the list is empty and upgradeHref is the way up.",
  inputSchema: {},
  annotations: ACCOUNT_READ,
}, async () => {
  const r = await account("GET", "/api/member/hl-view-alerts");
  if (!r.ok) return r.result;
  return okResult({ ...r.data, page: "https://bykaranteli.com/hyperliquid-whales/moves" });
});

server.registerTool("save_hl_view_alert", {
  title: "Save an alert on a view of the Hyperliquid large moves feed (writes to your account)",
  description: "Call this when the user asks to be alerted about large Hyperliquid moves, for example every move of $5M and more on BTC, the shorts of new wallets or every large move. A view is the accounts the feed shows, one coin or every coin, and one side or both; the alert tells the user about every move the view shows of min_usd and more, from the moment it is saved, on the channels picked. A view has one alert an account: saving the same view again changes its size line and channels (created is false). An account keeps 10 alerts on views; the route answers limit_reached at the limit and terminal_required on a Free account (alerts on views are part of Terminal and the plans above it). Messages are in English; a channel the account has not connected stays silent (connect Telegram or the phone at https://bykaranteli.com/dashboard/settings). Writes are rate limited per connection (sign-in or key) and each one is recorded on the account.",
  inputSchema: {
    accounts: z.enum(HL_VIEW_ACCOUNTS).optional().describe("one_sided (default: accounts that hold a direction), new (young wallets) or all."),
    coin: z.string().trim().max(40).regex(/^(?:[A-Za-z0-9]{1,10}:)?[A-Za-z0-9]{1,24}$/).optional().describe("One coin as Hyperliquid names it, e.g. BTC, HYPE, xyz:NVDA (a builder-deployed market carries its dex in front; any case); left out for every coin."),
    side: z.enum(["long", "short"]).optional().describe("long or short; left out for both sides."),
    min_usd: z.number().int().min(1000000).max(30000000).describe("The size line of the alert: 1000000, 5000000, 10000000 or 30000000."),
    channels: z.array(z.enum(HL_ALERT_CHANNELS)).describe("array, where the alert goes, one or more of telegram, push (the phone app or a browser with notifications on), email"),
  },
  annotations: ACCOUNT_WRITE_IDEMPOTENT,
}, async (args: Record<string, unknown> = {}) => {
  const accounts = args.accounts === undefined ? "one_sided" : HL_VIEW_ACCOUNTS.find((a) => a === args.accounts);
  if (!accounts) return errorResult(`Invalid input: accounts is one of ${HL_VIEW_ACCOUNTS.join(", ")}.`);
  const coin = typeof args.coin === "string" ? args.coin.trim() : "";
  if (coin && !HL_VIEW_COIN_RE.test(coin)) return errorResult("Invalid input: coin is a coin as Hyperliquid names it (BTC, HYPE, xyz:NVDA), or left out for every coin.");
  if (args.side !== undefined && args.side !== "long" && args.side !== "short") return errorResult("Invalid input: side is long or short, or left out for both.");
  const minUsd = HL_VIEW_SIZE_LINES.find((v) => v === args.min_usd);
  if (minUsd === undefined) return errorResult(`Invalid input: min_usd is one of ${HL_VIEW_SIZE_LINES.join(", ")}.`);
  const channels = hlAlertList(args.channels, HL_ALERT_CHANNELS);
  if (!channels || channels.length === 0) return errorResult(`Invalid input: channels names at least one of ${HL_ALERT_CHANNELS.join(", ")}.`);
  const body = { accounts, ...(coin ? { coin } : {}), ...(args.side ? { side: args.side } : {}), min_usd: minUsd, channels };
  const r = await account("POST", "/api/member/hl-view-alerts", body);
  if (!r.ok) return r.result;
  return okResult({ ...r.data, page: "https://bykaranteli.com/hyperliquid-whales/moves" });
});

server.registerTool("remove_hl_view_alert", {
  title: "Remove an alert on a view of the Hyperliquid large moves feed (writes to your account)",
  description: "Call this when the user asks to stop an alert on large Hyperliquid moves. Takes the id from list_hl_view_alerts; the alert is switched off, not deleted, and saving the same view again with save_hl_view_alert switches it on from that moment. An id that is not one of the account's alerts changes nothing and says so. Allowed on every plan.",
  inputSchema: {
    id: z.string().describe("string, the id from list_hl_view_alerts"),
  },
  annotations: ACCOUNT_DELETE,
}, async (args: Record<string, unknown> = {}) => {
  const id = typeof args.id === "string" ? args.id.trim() : "";
  if (!TRACKED_ID_RE.test(id)) return errorResult("Invalid input: id is the value list_hl_view_alerts returns.");
  const r = await account("DELETE", `/api/member/hl-view-alerts/${encodeURIComponent(id)}`);
  if (!r.ok) return r.result;
  if (r.data.removed === 0) return errorResult(`No alert on a view with id ${id} on this account; list_hl_view_alerts shows the ids.`);
  return okResult({ ok: true, id, removed: true });
});

}
