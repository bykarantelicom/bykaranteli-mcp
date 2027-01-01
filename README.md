# bykaranteli-mcp

[![bykarantelicom/bykaranteli-mcp MCP server](https://glama.ai/mcp/servers/bykarantelicom/bykaranteli-mcp/badges/score.svg)](https://glama.ai/mcp/servers/bykarantelicom/bykaranteli-mcp) [![ByKaranteli MCP connector](https://glama.ai/mcp/connectors/com.bykaranteli/mcp/badges/score.svg)](https://glama.ai/mcp/connectors/com.bykaranteli/mcp)

MCP (Model Context Protocol) server for **live crypto derivatives data**: funding rates, cross-exchange funding arbitrage, open interest pressure, liquidations, options, ETF flows, Fear & Greed and BTC dominance.

74 read-only and account tools over the public JSON API of [bykaranteli.com](https://bykaranteli.com/developers): the market data tools only read, and the alert and watchlist tools act on your own account through your key ([Account tools](#account-tools-alerts-and-watchlist)). Since 2026-09-10 the API asks programs for an account key: a **free key** comes with any verified account at <https://bykaranteli.com/dashboard/api> (30 requests a minute and 15,000 a month, public depth), and the Builder, Business and Scale plans raise the rate and the monthly fair use and unlock member depth (LiqMap on seven timeframes, 5-minute series) and a monthly allowance of x402 catalog calls within each plan's history window ([Plans and paid depth](#plans-and-paid-depth)). Set it as `BYKARANTELI_API_KEY`. Coverage differs by tool, and each tool's description says what it reads. Funding arbitrage, liquidations, order book depth, options, positioning and insurance funds are cross-venue: they read every exchange their board lists on bykaranteli.com/coverage. The per-symbol boards follow the most traded Binance USDT-M perpetuals.

## Hosted endpoint (no install)

Paste `https://mcp.bykaranteli.com` as a custom connector in any MCP-capable
assistant. The same tools, nothing to install. Every tool call needs your
account key (free at <https://bykaranteli.com/dashboard/api>); connecting and
listing the tools work without one.

In Claude the hosted server is listed in the Connectors Directory as a Community connector ([listing](https://claude.ai/directory/connectors/bykaranteli)): you add it there and sign in to your ByKaranteli account, with no address to paste. Anthropic screens Community connectors before listing them but has not reviewed them in depth. The listing is not an endorsement of ByKaranteli by Anthropic.

The key travels one of three ways:

- the request header `x-api-key: bk_...` (claude.ai custom connectors, Cursor,
  Claude Code);
- the request header `Authorization: Bearer bk_...`;
- the address `https://mcp.bykaranteli.com/?key=bk_...` for clients that cannot
  send headers (ChatGPT). Treat that address like a password and revoke the key
  if it leaks.

Or sign in with OAuth 2.1 where the client offers it (claude.ai custom
connectors: Authentication, Sign in; ChatGPT connectors: OAuth): the client
identifies itself with its client metadata document (an https client id the
authorization server reads, the way the 2026-07-28 MCP revision prefers) or
registers itself (RFC 7591), always with PKCE S256; you approve it once on
bykaranteli.com and it runs on a key of your own account, which the Data and
API page lists under connected apps. Discovery:
<https://mcp.bykaranteli.com/.well-known/oauth-protected-resource>.

A free account covers the API and the hosted MCP on one monthly counter;
Builder and above bring higher rates and member depth.

Step-by-step guide for beginners: https://bykaranteli.com/guide/connect

## Quick start

### Claude Code

Hosted, with sign-in (nothing to install, no key to copy): add the server, then type `/mcp` in Claude Code, pick
bykaranteli and choose Authenticate. A bykaranteli.com window opens; sign in or create a free account and press Allow.

```bash
claude mcp add --transport http bykaranteli https://mcp.bykaranteli.com
```

Or run the package locally with your account key ([get a free key](https://bykaranteli.com/register?utm_source=github&utm_medium=readme)):

```bash
claude mcp add bykaranteli -e BYKARANTELI_API_KEY=bk_... -- npx -y bykaranteli-mcp
```

### Cursor and VS Code

One click adds the hosted server; the editor asks you to sign in to bykaranteli.com, where a free account is made in
the same window.

[![Install MCP Server](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=bykaranteli&config=eyJ1cmwiOiJodHRwczovL21jcC5ieWthcmFudGVsaS5jb20ifQ%3D%3D) [![Install in VS Code](https://img.shields.io/badge/VS_Code-Install_Server-0098FF)](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522bykaranteli%2522%252C%2522type%2522%253A%2522http%2522%252C%2522url%2522%253A%2522https%253A%252F%252Fmcp.bykaranteli.com%2522%257D)

### Claude Desktop

Add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "bykaranteli": {
      "command": "npx",
      "args": ["-y", "bykaranteli-mcp"],
      "env": { "BYKARANTELI_API_KEY": "bk_..." }
    }
  }
}
```

### Other MCP clients

Any stdio MCP client works (Cursor and VS Code too, with your key): command `npx`, args `["-y", "bykaranteli-mcp"]`, env `BYKARANTELI_API_KEY`.

Requires Node.js 20 or newer (1.0.0; the 0.x releases ran on 18). On an older Node.js the server stops at start with one line that says so (1.1.5). The server speaks both the 2026-07-28 revision of the protocol and the 2025-era `initialize` handshake, so every MCP client released so far connects unchanged.

## Tools

| Tool | What it answers |
|---|---|
| `get_market_indices` | "What is the Fear & Greed index today?", "What is BTC dominance right now?" |
| `get_funding_heatmap` | "What are funding rates right now?", "What is SOL's funding?" |
| `get_funding_arbitrage` | "Any funding arb opportunities?", "Best venue to long/short BTC for carry?" |
| `get_pressure_scores` | "Which coins are over-leveraged / crowded right now?" |
| `get_top_movers` | "Biggest OI spikes today?", "Most extreme funding right now?" |
| `get_liquidations` | "How much was liquidated today?", "Did longs or shorts get flushed this week?" |
| `get_liquidation_leaderboard` | "What was the biggest liquidation today?", "When do liquidations cluster, Asia or US hours?" |
| `get_insurance_funds` | "How big is the Binance insurance fund?", "Did any exchange insurance fund shrink this week?" |
| `get_tokenized_stocks` | "How much tokenized Tesla exists onchain?", "Which tokenized stock trades furthest from the real share?" (`view: "premium"`), "Which price valued this wrapper's supply?" (`price_source`, `totals.priced_by`) |
| `get_etf_flows` | "Did the Bitcoin ETFs buy or sell yesterday?", "Cumulative ETH ETF inflow?", "XRP ETF flows this week?", "Net flow of the Bitcoin ETFs in 2026?" |
| `get_cot_positioning` | "Are hedge funds long or short Bitcoin?", "What did the COT report show?" |
| `get_options_snapshot` | "Where are the BTC option walls?", "What is DVOL / the zero-gamma level?" |
| `get_coinbase_premium` | "Are US investors buying Bitcoin?", "What does the basis trade pay?" |
| `get_flow_toxicity` | "Is toxic order flow building?", "What is BTC's VPIN right now?" |
| `get_options_flow` | "What are the big options players buying?", "Any block trades today?" |
| `get_slippage` | "How much slippage on a $1M market order?", "Which book is thinnest?" |
| `get_fomc_impact` | "What does BTC do on Fed days?", "When is the next FOMC meeting?" |
| `get_liquidation_cascades` | "What caused that flush?", "Who got liquidated this week?" |
| `get_monthly_report` | "What happened in crypto derivatives last month?", "How much was liquidated in October, and how much of it was longs?" |
| `get_open_interest` | "Is leverage entering the market?", "Are shorts building in XRP?" |
| `get_psi_charge` | "What liquidity state is the market in?", "Is parked money deploying?" |
| `get_theme_indices` | "Which crypto narrative is leading: AI, RWA, DePIN, memes, L2s, DeFi?" |
| `get_factor_board` | "Which indicators sit in an unusual band today, and what followed historically?" |
| `get_venue_markets` | "Total BTC open interest across exchanges?", "What is the DEX share of perp OI?", "Is USDT off peg anywhere?" |
| `get_leverage_tiers` | "How much leverage does Bybit allow on SOL?", "Which exchange has the highest max leverage for DOGE?", "Did any venue cut leverage on a coin this week?" |
| `get_withdrawal_status` | "Has KuCoin paused USDT withdrawals?", "Cheapest network to withdraw USDT from Gate?", "Which exchanges have withdrawals closed right now?" |
| `get_venue_profile` | "What do you record about Bybit?", "How many contracts does OKX list?", "Is HTX up, and what happened there this week?" |
| `get_settlements` | "What expires this week?", "When is the next BTC quarterly on OKX?", "At what price did the September future settle?" |
| `get_borrow_rates` | "What does it cost to borrow USDT on Binance?", "Cheapest venue to borrow ETH?", "Is stablecoin borrow spiking?" |
| `get_fee_table` | "What are Bitget's perp fees?", "Which exchange has the lowest taker fee?", "Did any venue change fees this week?" |
| `get_lead_lag` | "Does Coinbase or Binance move first?" |
| `get_iv_surface` | "What is BTC implied vol by expiry?", "Is downside protection expensive (skew)?" |
| `get_whale_tape` | "Are whales buying or selling right now?" |
| `get_correlations` | "How correlated is SOL to BTC over 30 days?" |
| `get_new_listings` | "Which perpetuals were listed this week, and where first?" |
| `get_macro_liquidity` | "What is the Fed balance sheet / RRP / stablecoin supply doing?" |
| `get_network_health` | "Bitcoin hashrate, difficulty, fees, mempool right now?" |
| `get_tradfi_board` | "TSLA perp funding rate? Which exchanges list NVDA perps? Is the stock session open?", "What do the stock perps on Coinbase's US exchange pay in funding?" (`venue: "coinbase_us"`) |
| `get_rsi_heatmap` | "Which coins are oversold on the daily? BTC RSI on 4h and 1w?" |
| `get_hl_whales` | "Are Hyperliquid whales net long BTC? What did the large accounts just flip? Who holds xyz:NVDA?" |
| `get_positioning` | "BTC long/short ratio on Binance? Are top traders net short ETH? CVD today?" |
| `get_coverage` | "Which exchanges are behind your liquidation totals? How fresh is the data?" |
| `get_orderbook_depth` | "Where is the biggest BTC bid wall? How deep is ETH within 2% on Coinbase vs Binance?" |
| `get_jupiter_perps` | "How much long vs short OI is on Jupiter SOL perps? Who topped Jupiter this week? What is the JLP APR?" |
| `get_solana_perps` | "Which Solana perp DEX has the most open interest? What is Pacifica's BTC funding and 24h volume? Phoenix SOL open interest? GM Trade versus Jupiter?" |
| `get_desk_notes` | "What did the desk observe in the derivatives data today? What happened on 14 October? Give me a dated, quotable sentence with its number and time." |
| `get_turkey_premium` | "What do lira buyers pay for bitcoin above the world price? What is the Turkey Premium Index and its score right now? Which Turkish exchange is dearest? What is USDT/TRY against the official rate?" |
| `get_data_proof` | "Can I verify a ByKaranteli number was not changed later? Show the on-chain proof for BTC funding right now. Which Solana transaction sealed the newest epoch?" |
| `get_cycle_indicators` | "Has the Pi Cycle crossed? Mayer Multiple and Puell today?" |
| `get_altseason` | "Is it altseason?", "What is the altcoin season index?" |
| `get_metric_context` | "Is today's funding extreme historically?", "Where does this reading sit in its distribution?" |
| `get_quantum_exposure` | "How much Bitcoin is quantum-vulnerable?", "What is the P2PK exposure?", "Were any long-dormant exposed outputs spent this week?" |
| `get_liqmap` | "Where are the BTC liquidation clusters?", "Where would leveraged longs get liquidated?", "Where are the gold (XAU) or crude oil (CL) liquidation clusters?" |
| `get_market_profile` | "Where is the BTC point of control today?", "What was yesterday's value area?", "Which naked POCs are still untested?" |
| `get_options_chain` | "How did BTC open interest move by strike today?", "Where is ETH ATM IV hour by hour?", "Which expiry gained the most open interest in 24h?" |
| `get_hl_positions` | "Where do Hyperliquid whales get liquidated on BTC?", "How much tracked notional sits below price?", "Where would xyz:GOLD longs get liquidated?", "Does the model agree with the tracked positions?" (default: the bands within 25% of the mark; `detail: "full"` for every band) |
| `get_hl_whale_moves` | "What did Hyperliquid's largest traders just open or close?", "How did this large BTC long get built?", "Which one-sided wallets added to shorts today?" |
| `get_hl_liquidation_risk` | "Which large Hyperliquid positions are closest to liquidation?", "How much would a 5% drop liquidate among the large accounts?", "Where do the large liquidation prices cluster?" |
| `get_venue_share` | "Which exchange had the most liquidations this week?", "How is perp open interest split by venue?" |
| `get_tradfi_gaps` | "What did the TSLA perp do over the weekend?", "How big was the Monday open gap on NVDA?", "How far apart were the venues overnight?" |
| `get_series` | "BTC open interest by hour for the last week?", "ETH funding on OKX since 1 September?", "Daily Coinbase premium this month?" (metric list, units and finest periods: <https://bykaranteli.com/api/series/metrics>) |

All market answers are JSON and carry a `source` URL to the human-readable page and a `provenance` block: `source_page`, `api_path`, the answer's own `generated_at`, `fetched_at`, and when the answer carries them the `venues` behind the number, `coverage` (`full`, `sampled` or `mixed`), `stale_venues` and `recorded_since`, plus the `proof` page (<https://bykaranteli.com/proof>). A field the answer does not carry is left out, never filled in. `generatedAt` at the top of an answer is the route's own timestamp, one it gives under another name such as `as_of` included; when the route gives none the answer carries no `generatedAt` and `provenance.generated_at` is null. The moment of the call is `provenance.fetched_at`, never the answer's time. Symbols accept both `BTCUSDT` and bare `BTC`.

Answers are sized for a model's context: a call without arguments returns a short first page (for example 30 rows, or the newest points of a series), never a whole board. Every shortened list is named in `trimmed` with `field`, `returned`, `total` and `more`, the parameter that returns the rest (`symbol`, `coin`, `asset`, `limit`, `days`, `detail` and the like); a filtered call keeps its full detail (`get_tokenized_stocks` with `underlying` keeps every wrapper and pair, with the short note and the newest Sunday of the weekend series). One answer is capped at 100,000 characters; above that the tool says how to narrow the call.

Sixteen large tools (get_liqmap, get_turkey_premium, get_correlations, get_hl_whales, get_options_flow, get_funding_arbitrage, get_desk_notes, get_positioning, get_coverage, get_new_listings, get_venue_markets, get_tokenized_stocks, get_factor_board, get_hl_whale_moves, get_hl_liquidation_risk, get_hl_positions) also take `detail`: `"compact"` answers a shorter page than the default one (fewer rows, numbers rounded to four fractional digits at or above 1 and to four significant digits below it, long free text cut, grids left out; every cut named in `trimmed`), `"full"` the whole route answer. get_liqmap and get_coverage keep their boolean form, where `true` means full. Since 1.1.0.

## Account tools (alerts and watchlist)

These tools read and change your own ByKaranteli account with the same key: the alert recipes that notify you on Telegram, email, push or webhook, and your watchlists. They never trade, move funds or touch another account.

| Tool | What it does |
|---|---|
| `parse_alert_text` | Turns "BTC funding above 0.05%" or "tell me when ETH drops 5% in a day" into the exact recipe, with a confidence and what the text left open. Rule based; saves nothing, never invents a threshold. |
| `list_alert_recipes` | Lists your alert recipes with their conditions, scope, channels and when each last fired. |
| `create_alert_recipe` | Saves an alert recipe (writes to your account). |
| `delete_alert_recipe` | Deletes one of your alert recipes by id (writes to your account). |
| `list_watchlists` | Lists your watchlists and the symbols on each. |
| `add_watchlist_symbol` | Adds a symbol to your default list or the list you name (writes to your account). |
| `remove_watchlist_symbol` | Removes a symbol from a list (writes to your account). |
| `list_tracked_addresses` | Lists the Hyperliquid addresses you follow, with their last positions (reads your account). |
| `add_tracked_address` | Follows a Hyperliquid address for position alerts; optional `kinds` (opens, adds, cuts, closes) and `channels` (telegram, push, email) set which moves alert you and where, also on an address you already follow (writes to your account; Terminal and above). |
| `remove_tracked_address` | Stops following an address (writes to your account). |
| `list_hl_view_alerts` | Lists your alerts on views of the Hyperliquid large moves feed: accounts, coin, side, size line, channels and when each last fired (reads your account). |
| `save_hl_view_alert` | Saves an alert on a view of the large moves feed (accounts, coin, side) with a size line and channels; saving the same view again changes it (writes to your account; Terminal and above). |
| `remove_hl_view_alert` | Switches off one of those alerts by id (writes to your account). |

- The write tools carry `readOnlyHint: false` (and `destructiveHint: true` for the ones that remove something), so clients that ask before a change will ask.
- How many recipes an account keeps follows its plan; past it, `create_alert_recipe` answers with the limit instead of saving.
- Every call counts on the key's plan like any other request; writes are also rate limited per key, and each write is recorded on the account with the key that made it.
- Recipes and watchlist changes show up at once on <https://bykaranteli.com/dashboard/alerts> and <https://bykaranteli.com/dashboard/watchlist>.
- If a tool call answers 401, the body's `error_description` says what to send and the `x-byk-mcp-auth` header names the cause: `key_required` (no credential at all), `key_unusable` (a header or the address carried no key: the `bk_...` placeholder, an unset variable, a non-Bearer scheme, an OAuth token of the wrong shape), `key_wrong_type` (a prepaid `bk_live_` key, which pays per call on /api/x402/* and does not open the MCP) or `key_unrecognised` (mistyped, expired or revoked). The `WWW-Authenticate` challenge starts the OAuth sign-in in clients that support it. This package forwards the REST body verbatim, so the same sentence reaches the model over stdio.

## Configuration

| Env var | Default | Purpose |
|---|---|---|
| `BYKARANTELI_API_KEY` | none | Account key (`bk_...`) sent as `Authorization: Bearer`. Free at <https://bykaranteli.com/dashboard/api>; required for programs from 2026-09-10 |
| `BYKARANTELI_BASE_URL` | `https://bykaranteli.com` | Override the API host (testing only). The key is sent to whatever host this names, so point it only at a server you trust. |

## Data notes

- The signal engine was retired in September 2026; this server publishes recorded market data only, no trading signals or performance claims.
- Funding, OI and pressure data refresh every 15 to 30 minutes; indices every 30 minutes.
- Nothing here is financial advice. See [bykaranteli.com/risk-guide](https://bykaranteli.com/risk-guide).

## Development

```bash
npm install
npm run build
node dist/index.js   # speaks MCP over stdio
```

Release notes per version: [CHANGELOG.md](https://github.com/bykarantelicom/bykaranteli-mcp/blob/main/CHANGELOG.md).

## License

Server: MIT. Data: personal and research use with attribution "ByKaranteli (bykaranteli.com)"; commercial use with the Business plan. Licence text: <https://bykaranteli.com/data#license>.

## Plans and paid depth

| Plan | Rate | Monthly | Depth |
|---|---|---|---|
| Free API | 30 / min | 15,000 | public pages |
| Terminal | 60 / min | 150,000 | public pages |
| Builder | 300 / min | 1,000,000 fair use | member depth, x402 catalog: 1,000 calls a month included over the last 90 days at up to 5,000 rows a call, summary series only, raw record routes paid per call |
| Business | 1,200 / min | 3,000,000 fair use | member depth, commercial licence, x402 catalog: 10,000 calls a month included over the last 365 days with raw records, monthly bulk exports over the same window |
| Scale | 3,000 / min | 10,000,000 fair use | member depth, derived redistribution, x402 catalog with no monthly ceiling over the whole archive with raw records, monthly bulk exports over the whole archive |

Prices: https://bykaranteli.com/pricing

A Free or Terminal key past its monthly figure gets 429 until
the month resets. A paid key past its fair use is never stopped: it answers at
the Free rate (30 a minute) until the month resets, with `x-quota-state: slow`
on every answer.

Full table: <https://bykaranteli.com/developers#tiers>. For recorded history and
raw records beyond the live snapshots, bykaranteli.com also exposes pay-per-call
x402 endpoints for anonymous agents (USDC on Solana or Base, priced per call,
no account): <https://bykaranteli.com/developers#x402> · machine catalog:
<https://bykaranteli.com/api/x402>. Builder, Business and Scale keys call those
routes unpaid within the plan's catalog allowance (table above); each included
call also counts as 10 requests of the monthly fair use. A call the plan does not
include answers `x402_allowance_used`, `history_window` or `raw_tier_required`, and a
route the plan does not carry answers `tier_required` (bulk exports start at Business):
pay it with a prepaid key in `x-api-key` while the account key stays in
`Authorization: Bearer`, or without the account key from a wallet.
