# Changelog

Notable changes to the `bykaranteli-mcp` package. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Dates are UTC and come from the git tag of each release (the version commit where no tag exists). The tool count is the number of tools the server registers in that release.

## [1.1.21] - 2027-01-01

74 tools. `get_etf_flows` passes on the net flow of each calendar year.

### Added

- `get_etf_flows` returns `calendar_years` when the dataset states it: the net flow of each calendar year on file, for the asset asked for (an array, oldest year first) or for every asset (a map) when none is asked. A year is the sum of the finalized daily net flows of its US trading days and carries `first_day`, `last_day`, `sessions`, `net_inflow_usd`, `in_progress` (the year can still gain a finalized day: its total runs through `last_day` and is not final) and `from_series_start` (the year the asset's series begins in: it is counted from `first_day`, not from the year's first trading day). The years come from the whole record and not from the returned window: the free dataset serves the newest 366 days, so from 3 January 2027 the rows a call can reach no longer add up to the whole of 2026. A provisional session is in no year. Against a site that does not state the years the answer is what 1.1.20 gave.

## [1.1.20] - 2026-12-30

74 tools. `get_hl_whales` and `get_hl_positions` no longer type the measured pace of the Hyperliquid position scan; they say where it is read.

### Changed

- The descriptions of `get_hl_whales` and `get_hl_positions` said the accounts outside the largest are read every 20 to 25 minutes, measured on 24 November 2026. Measured again on 30 December 2026, those accounts are read every 30 to 35 minutes: the list the scan reads (accounts with $250,000 or more in open positions together with the 1,000 largest by equity) grew from 2,771 to 3,762 accounts, and a pass still spends the same 1,600 requests. The largest accounts are still read every 5 minutes (in three passes watched on that day every account of that tier was taken in each pass). A description now says "the largest accounts every 5 minutes and the others in turn at the pace the venue's request limit allows", and that the answer's `note` gives the measured interval and its day. The route writes that note from the site's one constant, so the next measurement changes the answer without a release of this package. `note` is never trimmed: an answer carries it whole at every level of `detail`.

## [1.1.19] - 2026-12-28

74 tools. `get_tokenized_stocks` answers a shorter default page and ranks premiums; every answer's time and chart link say what was asked; `get_liquidations` takes every contract name its route takes.

### Changed

- Breaking: `get_tokenized_stocks` takes `top` up to 30 (it took 200) and its default page is shorter. Measured on 27 December 2026 at 21:28 UTC, the default answer was 43,686 characters and 20,313 of them did not depend on `top`: the route's note alone was 10,131 and eight Sundays of the weekend series 5,940. A call with `top` 40 or 200, and one with `detail: "full"` and no `underlying`, was over the 100,000 character ceiling (107,977, 408,685 and 881,983 characters) and returned nothing but the ceiling note. Now, unless `detail` is `"full"`, `note` is the route's short note and `weekend.sundays` holds the newest Sunday, with `underlying` too; both cuts are named in `trimmed` beside the cut wrappers and exchange pairs. `underlying` still returns every wrapper and pair of the stock. `detail: "full"` returns the route's answer whole, the long note and every Sunday included; without `underlying` it holds 5 stocks unless `top` says otherwise.
- Breaking: `generatedAt` at the top of an answer is the route's own time, also when the route gives it under another name such as `as_of`, so it agrees with `provenance.generated_at`; an answer whose route states no time carries no `generatedAt`. Until 1.1.18 the moment of the call stood there whenever the route had no field of that exact name: measured on 27 December 2026, `get_leverage_tiers` carried `generatedAt` 21:28:16 UTC (the call) beside `provenance.generated_at` 05:01:36 UTC (the reading), and the default `get_tokenized_stocks` answer 21:28:36 UTC beside 21:20:35 UTC. The moment of the call has its own field, `provenance.fetched_at`.
- `get_liquidations` says so at the start of `note` when no row of the symbol asked for is on file for the days asked: either no liquidation of it was recorded on those days, or the record holds no contract of that name. The zeros of such an answer cannot tell the two apart, and until now nothing said so.

### Added

- `get_tokenized_stocks` takes `view`. `board` is the default. `premium` answers two short lists, `above` and `below`: the wrappers that stand furthest above and below the real share, ranked by `premium_beyond_fee_pct`, the part of the premium beyond the pool's own fee. A wrapper inside its pool's fee is on neither list and exchange pairs are not ranked. `top` is the number of rows per list (default 10, up to 30), and `issuer`, `chain` and `underlying` narrow the ranking. While the stock market is closed no premium is measured: both lists are empty and `premium_state` is `"closed"`. An origin other than bykaranteli.com (`BYKARANTELI_BASE_URL`) has to serve the view; against one that answers with the board, the tool returns an error and not a board under the name of two lists.
- `get_etf_flows` passes on `window_since`, the first day of the 366 day window the free dataset serves, `series_since`, the first day on file of the asset asked for (of each asset when none is asked), and `generatedAt` when the dataset states its own time. `provenance.recorded_since` is the day ByKaranteli's own daily recording began: of the asset asked for, and of the file when none is asked, with `recorded_since_by_asset` beside it. The assets entered the record on different days and an asset's first capture filed the source's history too, so the day of an asset is neither the file's nor that of the asset's first row (XRP: first row 8 September 2026, recorded from 5 October 2026). Until 1.1.18 the field carried the first day of the dataset's window (2025-12-26 on 27 December 2026). When a returned row is older than the day the recording of its asset began, the note says that such rows are a backfill.

### Fixed

- `chart_url` and `chart_image_url` of `get_funding_arbitrage` and `get_funding_heatmap` open on the symbol asked for. Measured on 27 December 2026, each of the two with `symbol: "SOL"` linked the chart of BTCUSDT: their routes take no symbol, and the link was built from the route alone.
- `provenance.api_path` of `get_etf_flows` is the request the tool makes. With `asset: "SOL"` it said `etf-flows.json?asset=SOL` (measured on 27 December 2026), while the dataset takes no `asset` and the tool asked for it without one. The chart link stays on the asset asked for.
- `get_liquidations` takes contract names with a dash or Han characters, as its route does. On 27 December 2026 `龙虾USDT` was refused by the parameter's pattern. The parameter carries no pattern any more, only a length; the tool reads the spelling (`btc/usdt`, `BTC-USDT`, `BTC-USDT-SWAP` and `BTC` are all `BTCUSDT`) and answers an input error for a name the record cannot hold, a name that ends in a dash and another quote or contract word included (`BTC-PERP`, `BTC-USD`): every name on file ends in USDT.
- A symbol the chart cannot name (Han characters, a colon, a dot or a dash inside the name) gets no `chart_url`, instead of a link to another market. A separator inside one contract's name still reads as before: `BTC-USDT`, `BTC/USDT` and `BTC_USDT` are BTCUSDT.
- `provenance.generated_at` also reads a time given in milliseconds as `as_of_ms`, a number or a string of digits, the way the BYK Data Layer states it, so `get_data_proof` carries the time of its answer.

## [1.1.18] - 2026-12-24

74 tools. `get_cot_positioning` no longer calls the CFTC's report weekly; one title and one description.

### Changed

- `get_cot_positioning`: the title no longer says "weekly COT report" and the description no longer says the data is "updated every Friday". The CFTC's data carried one report a week until the report of 8 December 2026 and carries two a week since the report of 14 December 2026. The description now says what the answer's fields are measured against: a report is dated by the day its positions were counted (`report_date`); `hedge_funds_wow` and `institutions_wow` compare the newest report with the one dated six to eight days earlier (`week_earlier_report_date`) and are null when there is none; the change from the report before, which can be as little as two days earlier, is in `hedge_funds_change_since_previous_report` and `institutions_change_since_previous_report` (`previous_report_date`). The answer comes from the site and did not change with this release: the site has measured a week this way, and its answer has carried `week_earlier_report_date`, `previous_report_date` and the two fields of the change from the report before, since its release of 24 December 2026. The tool's name and parameters did not change.

## [1.1.17] - 2026-12-20

74 tools. `get_tradfi_board` takes a venue: the stock and index perpetual futures of Coinbase Derivatives, the US exchange; one description.

### Added

- `get_tradfi_board` takes `venue`. `binance` is the default and answers as before. `coinbase_us` answers with the stock and index perpetual futures of Coinbase Derivatives, a US exchange regulated by the CFTC, as the site has read them from the exchange's public product list every ten minutes since 17 December 2026 (`/api/public/us-perps`): per contract the last price, the last hourly funding round and that round on an 8 hour basis, the exchange's end of day count of open contracts and its dollar value, 24h volume, the session state and the Binance contract on the same stock. Two figures do not read like the Binance board's. The funding round is one hour, and the 8 hour figure is null while a contract's session is closed: the exchange publishes no rate for an hour in which the market is closed. The open interest is the exchange's count at the close of the prior trading session: it changes once a trading day and is not a live figure. With that venue `symbol` is a ticker, looked up among the stock and index contracts: the underlying's ticker or the exchange's contract code (`AAPL`, `V` or `VISA`, `US5`; `AAPLUSDT` is read as `AAPL`). The exchange's codes are its own (`PEP` is its PEPE contract, PepsiCo is `PEPSI`), so the tool never answers a ticker with a crypto contract. `market` is refused, because it filters the Binance board. The `symbol` pattern takes a ticker of one character and one with a dot (`V`, `BRK.B`); it asked for at least two letters or digits. Without a symbol the answer is the first 30 contracts by dollar open interest, and `limit` goes up to 150. The answer's `note` says what every field is.

### Changed

- The title of `get_tradfi_board` names both boards.
- `get_metric_context` says that a series whose reading changed is counted again from that day: until it holds 60 counted days the answer is `INSUFFICIENT_HISTORY` with `series_since`, the day the count began. The answer itself has said so since 19 December 2026; the description did not.

## [1.1.16] - 2026-12-18

74 tools. `get_liquidations` asks the site for its answer instead of downloading the whole dataset; four descriptions.

### Changed

- `get_liquidations` reads `/api/public/liquidations/daily`, a route that answers the question itself: the newest days on file, the totals and the sum per day over every matching row, and the largest rows. Until 1.1.15 the tool downloaded the whole `liquidations-daily` dataset at every call (298,069 rows and 57 MB of JSON on 17 December 2026) and filtered it itself, which took four to six seconds a call on the hosted endpoint and ended in an error whenever the file was not ready within the tool's 15 seconds (9 of 199 hosted calls from 12 to 17 December 2026). The answer keeps its fields and its figures: the route sums the dataset's own whole-dollar rows, and the name, the parameters and their bounds are unchanged. Three provenance fields say more than before: `api_path` names the new route, `generated_at` is the time the table was read (it was null) and `recorded_since` is the first recorded day, 2026-07-30 (it carried the first day of the dataset's 366 day window). `chart_url` and `chart_image_url` are unchanged: they open the chart of the symbol asked for, as they did in 1.1.15 (the copy of this file inside the 1.1.16 package says they used to open BTCUSDT whatever the symbol; that sentence is wrong, read from the 1.1.15 answer on 18 December 2026). A 200 answer that does not carry the answer's fields is the tool's error, not zeros. An origin other than bykaranteli.com (`BYKARANTELI_BASE_URL`) needs that route.
- `get_options_chain`: the `expiry` parameter no longer shows an example date. The example had become a day in the past, and a call that copied it was refused: the route takes the expiries its answer lists, at least a day out, and its refusal names them.
- `get_liquidation_leaderboard`: the `days` parameter names the five windows the session heatmap is folded over (7, 14, 30, 60 or 90). Any other value answers the default 30, as it did before; the description gave a range.
- `get_etf_flows` says how far its answer reaches: the tool reads the free dataset, which serves the newest 366 days, while the record itself begins 2025-05-20 (BTC and ETH), 2025-10-28 (SOL) and 2026-09-08 (XRP). The description read as if the tool returned the whole record.
- `get_tokenized_stocks` names `unit` on an exchange pair (what the exchange's quote is of: one wrapper token or one share; the premium is per share either way) and says when a pair carries a price and no premium: its last price has stood still, or its quote reads as the share's price in the other unit than its listing is filed under.

## [1.1.15] - 2026-12-09

74 tools. No tool changed: the package description and the README's coverage sentence.

### Changed

- The package description fits npm's 255 characters as whole sentences and says the data is read across exchanges. The longer one was cut by the registry in the middle of a sentence.
- The README's first paragraph says how coverage works: each tool's description says what it reads, six boards are cross-venue (funding arbitrage, liquidations, order book depth, options, positioning and insurance funds read every exchange their board lists on bykaranteli.com/coverage), and the per-symbol boards follow the most traded Binance USDT-M perpetuals. The old sentence began with Binance and could be read as a single-venue feed.
- The npm dist-tag `next` follows `latest`: it points at 1.1.15 since 9 December 2026 03:10 UTC and is moved with every release. It had pointed at 1.0.1, a package from before the account key. The copy of this file inside the 1.1.15 package says the tag was removed; the registry refused the removal to the release token, so the tag was moved instead.

## [1.1.14] - 2026-12-06

74 tools. Two first pages, one input fixed and seven tool descriptions.

### Changed

- `get_quantum_exposure` returns a first page of the newest snapshot's spent outputs: the first 10 of `latest.movement_events` in block order, `limit` (up to 50) for more, the cut named in `trimmed`. The tool had no input and returned every event: with the 99 spent outputs of the snapshot of 6 December 2026 the answer was 88,000 characters, and some fifteen more would have left nothing but the ceiling note. `movement_since_recording`, `movement_days` and `series` are whole in every answer. The description says what the three movement fields hold and that a spent output is a fact of the chain: the answer names no owner, no reason and no sale, and a spend is not evidence of a quantum attack.
- `get_leverage_tiers` shortens the change log the way the site's own table does: of a shortened list up to half the rows are moves of max leverage and the rest the newest other edits, each kind taking the room the other leaves, in the list's own order. Until now the page was the newest 30 rows, and on 6 December 2026 those were one morning's size edits with no leverage move among them. The description names the change log's fields (`kind`, `changed`, `cap_before`, `cap_after`, `cap_currency`, `changes_7d`, `changes_7d_size_only`) and the unit of a tier's floor and cap (`source_note` in the answer names the venues of each kind), and says that a row is the difference between two daily readings of a venue's ladder and states no reason. The venue examples no longer read as the whole list of venues.
- `get_theme_indices` describes the seven indices the answer holds (AI, RWA, DePIN, meme, L1, L2, DeFi), the dated basket log (`basket_log`) and the retired themes (`retired`). It still said eight indices and named the quantum theme, which was retired on 6 December 2026.
- `get_borrow_rates` describes the carry table as the answer carries it: the two basis trades a borrow rate belongs to (`carry_long_spot_pct`, `carry_short_spot_pct`), `carry_pct` as the larger of them with `carry_trade` naming it, what the figure does not count, and `carry_note` for the definitions. The venues are no longer named by hand: the answer names each.
- `get_new_listings` names `last_scan_at` and `scans`: the newest scan an exchange answered and each exchange's own, so an exchange that did not answer the last scan can be told from one that listed nothing.
- `get_coinbase_premium` names `fx_basis` on the kimchi and Turkey daily rows, the way a row's price was put into dollars, and says that rows of different bases are not compared with each other.
- `get_tradfi_board` names every market the board files a contract under: `TW_EQUITY` (Taiwanese equities, on Binance since 3 December 2026), `FX` and `OTHER` join the list, and the title says currency perps as well.

### Fixed

- `get_tradfi_board` takes `market: "FX"`. The parameter's pattern asked for three letters at least and refused it.

## [1.1.13] - 2026-12-02

74 tools. One tool description.

### Changed

- `get_tokenized_stocks` names the pool fee fields the answer carries since 2 December 2026: every wrapper comes with `pool_fee_pct` (the swap fee in percent of the pool that carries its premium, null when it is not on file) and `premium_beyond_fee_pct` (the part of its premium beyond that fee, 0 inside it), because a gap inside a pool's own fee cannot be traded: a buyer pays the fee on top of the price. The recorded `premium_pct` is unchanged.

## [1.1.12] - 2026-11-24

74 tools. Three tool descriptions.

### Changed

- `list_tracked_addresses` says what the answer has carried since 1.1.10: every followed address comes with `alerts`, its `kinds` (the moves it tells about; empty means every kind) and `channels` (where it goes; empty means none was picked, so Telegram first and email when no Telegram message went out).
- `get_hl_whales` and `get_hl_positions` give the cadence the scan reaches and the instant reading: the largest accounts every 5 minutes, the others every 20 to 25 minutes (measured on 24 November 2026; the venue's request limit sets the pace), and an account that trades a net $1,000,000 of a single coin between two readings is read at once. Until now they said the others were read every 15 minutes, the scan's target and not what it reaches.

## [1.1.11] - 2026-11-23

74 tools. One new tool.

### Added

- `get_monthly_report`: the report of one finished calendar month of crypto derivatives, the JSON twin of bykaranteli.com/reports. With `month` (`YYYY-MM` or `latest`): liquidations by UTC day in whole dollars with the long and short split, the largest coins, every market-wide cascade, US spot Bitcoin and Ether ETF sessions, the Coinbase premium by day, BTC price, open interest and the implied volatility index over the month, new perpetual listings, the coverage the totals stand on, a highest or lowest label only among months on the same coverage, the desk's dated note when there is one, and links to the page, its Markdown and its PDF. Without `month`: the months that have a report, newest first, each with its headline figures. Liquidation totals are a floor. A month's report appears about half an hour after midnight UTC on the first of the next month; a month without one answers 404 `no_report`. A value that is not `YYYY-MM` or `latest` is refused before any call. Reads `/api/public/monthly-report`; the provenance names `/reports` as its page.

## [1.1.10] - 2026-11-22

73 tools. Three new account tools and two new inputs.

### Added

- `list_hl_view_alerts`, `save_hl_view_alert` and `remove_hl_view_alert`: the alerts on views of the Hyperliquid large moves feed, the same alerts the box on bykaranteli.com/hyperliquid-whales/moves saves. A view is the accounts the feed shows (`one_sided`, `new`, `all`), one coin or every coin and one side or both; the alert tells about every move the view shows of `min_usd` and more (1000000, 5000000, 10000000 or 30000000), from the moment it is saved, on the channels picked (`telegram`, `push`, `email`). A view has one alert an account, so saving it again changes its size line and channels; an account keeps 10. Terminal and the plans above it; a Free account gets an empty list and the way up. A removed alert is switched off, not deleted. Read and write `/api/member/hl-view-alerts` with the account key.
- `add_tracked_address` takes optional `kinds` (`opens`, `adds`, `cuts`, `closes`) and `channels` (`telegram`, `push`, `email`): after the follow is made, or on an address already followed, the tool writes them through `PATCH /api/member/hl-addresses/{id}` and answers with the settings saved.

## [1.1.9] - 2026-11-22

70 tools. One tool's default answer.

### Changed

- `get_hl_positions` takes `detail` (`"compact"`, `"full"`) and answers a shorter page by default. The BTC map had grown to some 480 liquidation price bands since the scan reads every account with large positions (about 46,000 characters). Without `detail`, the `long` and `short` bands within 25% of the mark on either side, or the nearest 30 of a side when that is more (the 60 bands with the most notional when an answer carries no mark), and at most the newest 168 hours of `history`; `"compact"` keeps the bands within 10% or the nearest 12 (24 bands without a mark) and 48 hours, figures rounded; `"full"` returns the whole route answer, as before. Every cut is named in `trimmed`; `largest`, `totals` and `model_comparison` are always whole. `coin` and `hours` work as before; sixteen tools now take `detail`. The route, `/api/public/hyperliquid-positions`, is unchanged.

## [1.1.8] - 2026-11-21

70 tools. Two new tools.

### Added

- `get_hl_whale_moves`: the large Hyperliquid moves of the last 24 hours, one card per position: the latest change (opened, added, cut, closed, flipped), the wallet's behaviour label (one-sided, two-sided, new wallet; an address is never given a name), the open position with its liquidation price and the distance to it, or the estimated result once it ended, and the steps of the position so far. Every key reads the moves of $10M and more on one-sided accounts; moves from $1M and the filters (`coin`, `side`, `accounts`, `min_usd` below $10M) are part of Terminal and the plans above it. A Free key reads this feed 30 minutes late. Reads `/api/public/hyperliquid-moves`.
- `get_hl_liquidation_risk`: the large Hyperliquid positions by the price move that reaches their liquidation price: the dollars within 5% and 10%, a ladder in steps of 1% and the positions nearest first. Rows of $10M and more on one-sided accounts are open to every key, the rows from $1M and the filters are part of Terminal and above; not delayed. Reads `/api/public/hyperliquid-liquidation-risk`.
- Both take `detail` (`"compact"`, `"full"`); fifteen tools now do.

### Fixed

- `get_hl_positions`: the source page in its provenance is the whale tracker's page, `/hyperliquid-whales`; it named a page that does not exist.

## [1.1.7] - 2026-11-21

68 tools. Text and one input pattern.

### Changed

- `get_hl_whales` and `get_hl_positions` describe the wider Hyperliquid universe: every account whose open perpetual positions add up to a large sum, found in the venue's public fill record, together with the largest accounts by equity, read on the main dex and on the builder-deployed dexes. The largest accounts are read every 5 minutes, the others every 15 minutes or as fast as the venue's request limit allows. No universe size is named: it changes from scan to scan. The hosted endpoint sends the same text.
- The `coin` input of both tools accepts a builder-deployed market with its dex in front (`xyz:NVDA`, in any case) and passes the name on as written; the API matches the case itself. Before, the input was upper-cased and refused a colon.

## [1.1.6] - 2026-11-18

68 tools. Text only, no behaviour change.

### Changed

- `get_hl_whales` names no universe size: the title and the description say the largest accounts by equity. They used to say the top 300; the scan has covered the 1,000 largest accounts by equity since 30 Sep 2026, and the tool has returned that board since then. The hosted endpoint sends the same text.

## [1.1.5] - 2026-11-15

68 tools. Start-up only, no tool change.

### Changed

- On a Node.js older than 20 the server stops at start with one line on stderr that names the Node.js it needs and the one it runs on, and exits with code 1. Before, the start failed with an import error from inside a dependency. On Node.js 20 and newer the server behaves exactly as before.

## [1.1.4] - 2026-11-11

68 tools. Text only, no behaviour change.

### Changed

- `get_whale_tape` describes its rows as sweeps: each row is one aggressive market sweep, the same-side prints on a symbol summed over a short rolling window (a long burst continues in the next row). The title and description used to call each row a print. The tape has always summed prints over a one-second window; since 11 Nov 2026 a row holds the whole burst. The hosted endpoint sends the same text.

## [1.1.3] - 2026-11-09

68 tools. Rounding and text, no tool change.

### Changed

- Compact answers (`detail: "compact"`, and the capped answers of the AI desk on bykaranteli.com) round every non-integer figure at the source the way the desk has rounded them since 25 Oct 2026: a number at or above 1 keeps four fractional digits, a smaller one four significant digits after its leading zeros (-2.277861334108239 becomes -2.2779, 0.000123456789 becomes 0.0001235). Before, `toPrecision(6)` applied, and a model told to copy figures as written copied a 16-digit percent into an answer. A rule's `significant` keeps the older form.
- The notes of `get_liquidations` and `get_liquidation_leaderboard` describe the floor per venue feed and point at `get_coverage` for the counted venue list; they no longer read as if Binance were the only source.

### Dependencies

- zod `^4.6.7` (GHSA-mrhx-c7xc-m3w5), the range the site itself runs.

## [1.1.2] - 2026-11-09

68 tools. Text only, no behaviour change.

### Added

- The server now sends `instructions` in its `initialize` answer: one paragraph a client model reads before its first call. It says that every market-data tool is read-only and the account tools that write are marked, that a free key is for evaluation and personal scripts while a bot, a dashboard or a polling agent that runs continuously takes a plan, that a tool is called no more often than its data refreshes, and that a 429 answer carries `retry-after`. The hosted endpoint has sent the same paragraph since 7 Nov 2026; the release check compares the two.

## [1.1.1] - 2026-11-03

68 tools. Text only, no behaviour change.

### Changed

- `get_liqmap`: the description and the `symbol` parameter now name the stock and commodity perps the map covers (XAU gold, XAG silver, CL WTI crude, BZ Brent, NATGAS, COPPER, XPT platinum, XPD palladium, stocks by ticker), so an assistant asked for the gold or oil liquidation map picks the tool and the right contract code.

## [1.1.0] - 2026-10-24

68 tools.

### Added

- `detail` on thirteen large tools (get_liqmap, get_turkey_premium, get_correlations, get_hl_whales, get_options_flow, get_funding_arbitrage, get_desk_notes, get_positioning, get_coverage, get_new_listings, get_venue_markets, get_tokenized_stocks, get_factor_board): `"compact"` answers a shorter page than the default one (fewer rows, numbers rounded to six significant digits, long free text cut, the LiqMap heatmap grid and axes left out, each pair of the correlation matrix once for BTC and ETH), `"full"` the whole route answer (still under the 100,000 character ceiling of every answer), omitted the default first page. Every cut is named in `trimmed` as before. get_liqmap and get_coverage keep their boolean form, where `true` means full. Measured against the live routes on 24 Oct 2026: every compact answer under 25,000 characters.
- `compact` entry (`bykaranteli-mcp/compact`): `compactValue`, `compactToolText` and the per-tool `COMPACT_RULES`, the code the compact pages use, exported for hosts that run the tools in process and cap an answer's size themselves (the AI desk on bykaranteli.com).
- `headersProvider` in the register options: extra request headers read per outbound fetch, for a host that marks member depth for the caller it answers for. Never a credential.

## [1.0.1] - 2026-10-23

68 tools.

### Changed

- The stderr line for a frame the server could not use collapses whitespace before it is cut to 300 characters (a validation issue list spanned nineteen short lines; security review of the 1.0.0 release).
- `serveStdio` is called with `legacy: "serve"` spelled out (the SDK's default), so a later change of that default cannot drop the 2025-era clients unnoticed (independent review of the 1.0.0 release).

## [1.0.0] - 2026-10-23

68 tools.

### Changed

- The server moved from the maintenance line of the MCP TypeScript SDK (`@modelcontextprotocol/sdk` 1.32) to its stable line, `@modelcontextprotocol/server` 2.3, which implements the 2026-07-28 revision of the protocol. The tools, their names, descriptions, inputs and answers are unchanged.
- Both protocol eras are served: a client that opens with the 2025-era `initialize` handshake (every client released before the 2026-07-28 revision) is served exactly as 0.36 served it, on the revision it negotiates; a client that opens with a 2026-07-28 per-request envelope (`server/discover` first) is served on that revision, with `resultType`, the cache fields on the cacheable results and the server identity in `_meta`. The era is decided by the opening exchange and pinned for the connection.
- Node.js 20 or newer is required (the SDK's floor; the 0.x releases ran on 18).
- Tool input errors no longer carry the `MCP error -32602:` prefix the 1.x SDK added to the text: a tool error now starts with `Input validation error: Invalid arguments for tool <name>: ...`, and the 2,000-element ceiling reads `Invalid arguments for tool <name>: arguments contain more than the maximum of 2000 elements`. A call to a tool name the server does not have is a JSON-RPC error (`-32602`, `Tool <name> not found`) instead of a tool error result.
- Advertised input schemas carry `$schema` (JSON Schema 2020-12) and no longer carry `additionalProperties: false` (the SDK's conversion); the properties, types, enums and descriptions are unchanged.
- The README's OAuth paragraph names client metadata documents, which the hosted endpoint's authorization server accepts from this release's web deployment on.

## [0.36.2] - 2026-10-23

68 tools.

### Changed

- `@modelcontextprotocol/sdk` floor raised from `^1.12.0` to `^1.32.1`: the SDK's October 2026 advisories (OAuth client redirect handling, experimental task sessions, the DoS through deeply nested tool arguments, GHSA-46jr) are fixed from 1.32.0, and an install of this package now resolves at least that version.
- The stdio server sets `maxToolInputElements` to 2,000 (an SDK 1.32 option): a `tools/call` whose arguments carry more than two thousand array elements and object members combined is answered `-32602` before validation. The largest real input, an alert recipe, is a few dozen members. The hosted endpoint on bykaranteli.com applies the same ceiling.
- Tool input errors read as `<message> at <path>` lines (SDK 1.32 formats Zod issues this way, one per line) instead of the earlier raw issue dump; a `tools/call` without an `arguments` member is validated as `{}` (so a tool whose inputs are all optional answers instead of refusing).

## [0.36.1] - 2026-10-21

68 tools.

### Changed

- `get_series`: the description and the `to` parameter state the public window rule the route enforces since 2026-10-20: a `to` before the newest 300 bars of the period needs member depth (Builder and higher plans) and answers 403 `history_member_only` otherwise, except daily and coarser price bars, which stay open to every plan. The handler is unchanged: the route's own sentence reaches the model as the tool error.
- `list_alert_recipes`: the description names `reachable` (whether a delivery channel is set up for the recipe) and `channels_available` (the delivery channels the account has connected), both in the answer since the web release of 2026-10-18.
- README: the 401 causes paragraph (`x-byk-mcp-auth`: `key_required`, `key_unusable`, `key_wrong_type`, `key_unrecognised`; the `WWW-Authenticate` challenge starts the OAuth sign-in).
- Short default answers, two more (the 0.35.0 rule; the package smoke test caught both at 46,000 and 47,000 characters): `get_factor_board` returns the first 40 rows without `limit` (`rows_total`, `rows_returned` and `trimmed` as on the other boards; `limit` up to 400 for the whole board), and `get_desk_notes` returns the newest 25 notes of the last 24 hours without arguments (`count` says how many came back; `limit` up to 100; `day` or `since` keep the route's 50).

## [0.36.0] - 2026-10-15

68 tools.

### Added

- `get_desk_notes`: the desk notes, short dated observations the ByKaranteli desk writer publishes from the platform's own recorded derivatives data, newest first, with publish time, news value, the board each reads from, the coins it names and a permanent URL; one UTC day (`day`), a window of up to 7 days (`since`), one card type (`type`), the text in zh, ru or ko (`lang`).

## [0.35.1] - 2026-10-11

67 tools.

### Changed

- Every tool carries `annotations.title`, the same text as its top-level `title`: directory portals (the Claude Connectors Directory among them) read the display name there. The read-only, destructive, idempotent and open-world hints are unchanged.
- Descriptions name plans, not keys: depth and limits follow the account's plan whether the client signed in with OAuth or sends an account key (`get_liqmap`, `get_series`, `get_options_chain`, `get_solana_perps`, the account tools).
- `get_series` returns the newest 300 bars when neither `from` nor `limit` is given (Builder and higher plans received 1,000 by default, 64,700 characters for price); `limit` and `from`/`to` still return up to 5,000.

## [0.35.0] - 2026-10-11

67 tools.

### Changed

- Short default answers. Twenty market tools answered between 48,000 and 234,000 characters on a call without arguments, and `get_venue_markets` answered nothing but the ceiling note. A call without the detail parameters now returns a first page: every shortened list is named in `trimmed` (`field`, `returned`, `total` and `more`, the parameter that returns the rest), and a shortened main list carries `rows_total` and `rows_returned`. Items are kept or left out as the route sent them; nothing is recomputed, field names stay, and `provenance` still describes the full route answer. Filtered calls (one symbol, coin, asset, pair, underlying or venue) keep their full detail.
- The result ceiling is 100,000 characters (was 240,000), under the 25,000 tokens Claude Code allows one tool result by default. `get_macro_liquidity` and `get_network_health` with a long `days` window and no `series` answer, when every series would pass it, with the series keys and the latest values instead of the generic ceiling note.
- Defaults per tool: `get_tradfi_gaps` 15 underlyings in the summary and the latest window; `get_borrow_rates` the last 24 hours of each series; `get_positioning` the 10 most traded perps and 24 points per CVD series; `get_macro_liquidity` and `get_network_health` the newest 7 points of each series; `get_tradfi_board`, `get_rsi_heatmap`, `get_solana_perps`, `get_hl_whales`, `get_settlements`, `get_withdrawal_status` and `get_leverage_tiers` 30 rows per list (`get_leverage_tiers` also the first 5 tiers of each ladder); `get_venue_markets` the 30 venue markets with the largest open interest; `get_liquidations` 30 rows without a symbol (summary still covers every matching row); `get_tokenized_stocks` 10 stocks (was 20) with their first 3 wrappers and 3 exchange pairs; `get_coverage` the first 30 snapshot feeds, English notes only and no matrix cells; `get_coinbase_premium` and `get_turkey_premium` the last 7 days of daily rows; `get_funding_arbitrage` the first 5 venue legs per row; `get_liqmap` the 30 real levels nearest the price and the 30 newest real prints; `get_lead_lag` the last 7 daily rows per pair.

### Added

- Parameters that return the detail: `limit` on `get_liquidations`, `get_tradfi_gaps`, `get_positioning`, `get_tradfi_board`, `get_leverage_tiers`, `get_rsi_heatmap`, `get_settlements`, `get_hl_whales`, `get_solana_perps`, `get_withdrawal_status` and `get_venue_markets`; `asset` and `hours` on `get_borrow_rates`; `cvd_points` on `get_positioning`; `series` on `get_macro_liquidity` and `get_network_health` (one key over a long window); `order` (asc with `sort`, most oversold first) on `get_rsi_heatmap`; `base` on `get_settlements`; `symbol` on `get_funding_arbitrage`; `days` on `get_coinbase_premium` and `get_lead_lag`; `daily_days` on `get_turkey_premium`; `detail` on `get_coverage` and `get_liqmap`.

## [0.34.6] - 2026-10-09

67 tools. README only; the server code is the same as 0.34.3.

### Changed

- README x402 paragraph: a route the plan does not carry answers `tier_required` (bulk exports start at Business), next to `x402_allowance_used`, `history_window` and `raw_tier_required`; paying such a call with a prepaid key in `x-api-key` keeps the account key in `Authorization: Bearer` (a key sent in `x-api-key` is read as the account key).

## [0.34.5] - 2026-10-09

67 tools. README only; the server code is the same as 0.34.3.

### Changed

- README introduction: the paid plans bring a monthly allowance of x402 catalog calls within each plan's history window (it said the catalog was included in the monthly fair use, which the 2026-10-09 ladder replaced with a ceiling and a window), with a link to the plan table.

## [0.34.4] - 2026-10-09

67 tools. README only; the server code is the same as 0.34.3.

### Changed

- README plan table and x402 paragraph follow the 2026-10-09 plan ladder: Builder includes 1,000 x402 catalog calls a month over the last 90 days at up to 5,000 rows a call, with raw record routes paid per call; Business 10,000 a month over the last 365 days with raw records; Scale has no monthly ceiling and reads the whole archive. A call past the ceiling, before the window or on a raw record route below Business answers with the way to pay per call (a prepaid key in `x-api-key`, or a wallet without the account key) or to move up a plan.
- README bulk exports line names its window: Business the last 365 days, Scale the whole archive (Scale listed "daily raw" exports, which the plan never carried).

## [0.34.3] - 2026-10-08

67 tools.

### Fixed

- `chart_url` of `get_liquidations` and `get_etf_flows` opens the symbol or asset the call filtered on (the dataset path carried no filter, so every link opened BTCUSDT).
- `chart_url` of `get_options_snapshot` with a venue sets the options levels' own key (`lvv`), not the OI and funding panes' venue (`v`), so the chart draws the same venue's levels the answer reports.

## [0.34.2] - 2026-10-08

67 tools.

### Changed

- Provenance `chart_url`: the venue asked for rides on the link as `v`, a bounded window (`to` plus `limit` bars, or `from` and `to`) as `r=from..to` in unix seconds, and the routes behind `get_liquidations`, `get_etf_flows` and `get_liquidation_cascades` (the dataset and incident routes) now have chart twins too; the liquidation twins open the recorded event marks (`rv=1`).
- `get_series`: the description says which periods stay member depth on a key (1m, 3m, 5m, 10m) and that the answer names the venue it was read from (`venue`) and every venue a market-wide series sums (`venues`).

## [0.34.1] - 2026-10-07

67 tools.

### Changed

- `get_series`: `period` accepts the sixteen bar periods the API serves since 2026-10-07 (1m, 3m, 5m, 10m, 15m, 30m, 1h, 2h, 4h, 6h, 8h, 12h, 1d, 3d, 1w, 1M); the package listed five. Periods under 15m stay member depth on a key.

## [0.34.0] - 2026-10-07

67 tools.

### Changed

- `get_series`: `metric` accepts `funding_agg`, the 8h funding rate weighted by open interest across every perp venue the 10-minute venue recorder reports (the SuperChart's all-venue funding pane); the description names it next to the single-venue `funding`.

## [0.33.0] - 2026-10-07

67 tools.

### Added

- Provenance: every answer whose route has a chart twin carries `chart_url` (the SuperChart address that opens on the same symbol, period and layers) and `chart_image_url` (a 1200 x 630 PNG of that view) next to `source_page` and `api_path`. Routes with a twin: series, the liquidation map and liquidation routes, options, funding and the funding heatmap, open interest, positioning, ETF flows and Hyperliquid whales.

## [0.32.0] - 2026-10-06

67 tools.

### Changed

- `get_etf_flows`: `asset` accepts `XRP` next to `BTC`, `ETH` and `SOL` and returns the US spot XRP ETF daily rows (net inflow, total net assets, cumulative inflow since launch, value traded, in USD). The description gives each asset's first day (BTC and ETH since 2025-05-20, SOL since 2025-10-28, XRP since 2026-09-08) instead of one history length for all.

## [0.31.0] - 2026-09-30

67 tools.

### Added

- `get_options_chain`: the option chain hour by hour from ByKaranteli's own capture of every listed venue: open interest and mark IV per expiry and strike, the change over 1h and 24h, the front expiry's ATM IV path.
- `get_hl_positions`: the liquidation price map of the largest Hyperliquid accounts per coin, with a comparison against the LiqMap model and an hourly archive.
- `get_venue_share`: each counted exchange's share of the recorded liquidations and of perpetual open interest over 1, 7 or 30 days.
- `get_tradfi_gaps`: stock, index and commodity perpetuals against the cash close over weekends and nights, checkpoint by checkpoint, with the realised open gap.
- Account tools for Hyperliquid address tracking (Terminal and above): `list_tracked_addresses`, `add_tracked_address`, `remove_tracked_address`.
- OAuth 2.1 sign-in on the hosted endpoint: the client registers itself, the user approves once, the token runs on the account's own key; the key path stays.

- `get_series`: the recorded series of one metric for one perpetual (price candles, volume, perp and spot CVD, open interest, funding, liquidations, long/short ratios, RSI, Coinbase premium, ETF flows, borrow rates, Hyperliquid whale net), by period, window (`from`, `to`) or newest bars, on another venue for price, OI, funding and borrow; `/api/series`, metric list at `/api/series/metrics`.
- Account tools that act on your own account with your key: `list_alert_recipes`, `create_alert_recipe`, `delete_alert_recipe`, `list_watchlists`, `add_watchlist_symbol`, `remove_watchlist_symbol`. The four that change something are annotated `readOnlyHint: false` (the two that remove, `destructiveHint: true`), count on the key's plan, are rate limited per key and recorded on the account; the plan's recipe limit comes back as the tool answer.
- `parse_alert_text`: a sentence such as "BTC funding above 0.05%" or "tell me when ETH drops 5% in a day" becomes the recipe it describes, with a confidence, a summary and what the text left open; rule based, saves nothing, never invents a threshold.
- A `provenance` block on every market answer: source page, API path, the answer's own timestamp, fetch time, and when the answer carries them the venues, `full`, `sampled` or `mixed` coverage, stale feeds and first recorded day, plus the proof page.

### Changed

- The README plan table leaves prices to <https://bykaranteli.com/pricing>, and the x402 catalog is included in the monthly fair use of Builder and above (each call counts as 10 requests) instead of a separate monthly allowance.

## [0.30.8] - 2026-09-30

52 tools.

### Added

- `get_market_profile`: the daily TPO Market Profile of a Binance USDT-M perpetual from ByKaranteli's own minute bars (point of control, 70% value area, first-hour initial balance, volume point of control, naked points of control of the last 60 recorded days, the latest day's profile per bucket); `/api/public/market-profile`.

## [0.30.7] - 2026-09-30

51 tools.

### Changed

- `get_options_snapshot` describes the per-expiry rows the API now returns (`expiries`: open interest by side, the max pain strike, the one-sigma implied move the ATM IV prices).

### Added

- This changelog ships inside the npm package, and the README links to it.

## [0.30.6] - 2026-09-30

51 tools.

### Fixed

- Source links of the IV surface, metric context, leverage tiers and open interest history tools point at pages that exist, and the options snapshot and options flow descriptions name the wall side, the single ATM strike and how multi-leg trades are netted.

## [0.30.5] - 2026-09-28

51 tools.

### Fixed

- `get_tokenized_stocks` accepts all twelve issuers, `get_solana_perps` passes the symbol as typed so mixed-case markets (kBONK, kPEPE, kSHIB) reach their history, and `get_turkey_premium` says KuCoin TR contributes the USDT pairs only.

## [0.30.4] - 2026-09-25

51 tools.

### Changed

- `get_solana_perps` covers six venues (Jupiter, Pacifica, Phoenix, GM Trade, Velocity, Bullet) with one-sided open interest and history on every venue but Jupiter.

## [0.30.3] - 2026-09-25

51 tools.

### Added

- `get_solana_perps`: the Solana Perps board with venues summed, every market and Pacifica hourly history.

## [0.30.2] - 2026-09-25

50 tools.

### Changed

- The hosted endpoint needs an account key; the README, the registry description and the remote header say so.

## [0.30.1] - 2026-09-24

50 tools.

### Changed

- `get_tokenized_stocks` describes `price_source` per wrapper and `totals.priced_by`.

## [0.30.0] - 2026-09-23

50 tools.

### Added

- `get_tokenized_stocks`: tokenized stock wrappers onchain and on exchanges.

## [0.29.0] - 2026-09-23

49 tools.

### Added

- `get_insurance_funds` (exchange insurance funds on Binance, Bybit, OKX and Gate) and a `venue` argument on `get_options_snapshot` (all, deribit, bybit, binance, okx, delta); `get_orderbook_depth` reports held-out books and venue wording no longer carries hand-written lists.

## [0.28.3] - 2026-09-20

48 tools.

### Added

- `get_liquidation_leaderboard`: the largest single liquidations over 24 hours, 7 days and 30 days, with a 30-day session heatmap.

## [0.28.2] - 2026-09-20

47 tools.

### Changed

- `get_positioning` names six venues (Gate, HTX and Bitget joined on 2026-09-20).

## [0.28.1] - 2026-09-20

47 tools.

### Fixed

- `get_pressure_scores` keeps the `byk_proof` reference in its slim output.

## [0.28.0] - 2026-09-18

47 tools.

### Added

- `get_data_proof`: onchain proofs of the BYK Data Layer on Solana and Base.

## [0.27.2] - 2026-09-17

46 tools.

### Changed

- The README lists `get_turkey_premium`, every description states the same tool count, and the `server.json` and Cursor plugin versions caught up with the package.

## [0.27.1] - 2026-09-17

46 tools. No git tag; the date is the version commit.

### Changed

- `get_turkey_premium` describes the Turkey Premium Index, its score and its regime.

## [0.27.0] - 2026-09-17

46 tools. No git tag; the date is the version commit.

### Added

- `get_turkey_premium`: TRY reference prices from eight Turkish venues and the premium in basis points.

## Earlier versions

Release notes for 0.26.3 and earlier are not recorded in this file; the git history and tags of this repository carry them.
