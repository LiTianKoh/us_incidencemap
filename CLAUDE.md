# INCIDENCE — Causal Map of the US Financial Market

## What this is
A causal diagram tool linking US market actors, indicators, sectors and events.
Supports path tracing, event replay, empirical edge enrichment (daily + monthly,
per regime), regime detection, AI-assisted event ingestion, and a counterfactual
shock simulator.

The graph is open-ended: nodes and edges are added continuously through AI
ingestion as markets evolve. **Do not hard-code node/edge/event counts in docs or
code** — read them from `GET /summary` or the JSON files.

## Stack
- Backend: Python 3.11, FastAPI, NetworkX, DuckDB, pandas, yfinance, fredapi
- Frontend: React (Vite), Cytoscape.js, TailwindCSS v3, Recharts
- Data: JSON seed files in backend/data/ (the source of truth for the graph),
  price/macro/edge-stat tables in DuckDB

## Structure
backend/
  data/    nodes.json, edges.json, events.json, ticker_map.json (ticker -> node),
           db.py, ingest.py, gpr.py, gpr/ (downloaded file), market_data.duckdb
  graph/   loader, queries, enrichment (edge stats), regimes, regime_tagger,
           simulator, portfolio (holdings shock P&L), coverage (report),
           backtest (walk-forward validation)
  api/     main.py (FastAPI)
frontend/src/
  api/client.js            fetch wrappers for every endpoint
  useUndo.js               shared undo/redo history hook
  App.jsx                  7-tab sidebar: inspector / paths / events / ai / sim / portfolio / validation
  components/              GraphCanvas, NodeInspector, PathFinder, EventPanel,
                           AIIngestion, Simulator, Portfolio, Validation, MiniChart,
                           TabBar (scrollable tabs with arrows)
docs/                      logo + screenshots; README.md, UserGuide.md at root
start.sh / start.ps1       one-terminal launchers (Mac/Linux, Windows)

## Schemas
- Node: { id, label, type, description } — type: actor | market | indicator | sector
- Edge: { source, target, direction (1/-1), label, lag_days, confidence (1-3),
          magnitude, notes, regimes[] } — empty/missing regimes = active in all
- Event: { id, label, date, type, description, affected_nodes, primary_direction }
- DuckDB: prices, macro, edge_stats (PK source, target, lag_days, freq, regime)

## Core concepts
- Regimes (from FEDFUNDS + VIX): zirp, hiking, easing, risk_off (priority), normal.
  Auto-tagger tags an edge to a regime when regime R² >= 1.25x the 'all' baseline
  and n >= 20.
- Regime monitor (regime_monitor.py; GET /regime/monitor, POST /regime/refresh; the regime badge
  on the graph opens the panel). The official regime is month-end FEDFUNDS + VIX, so it lags.
  The monitor adds a DAILY provisional nowcast from the latest VIX close and the daily FRED
  series DFF (same thresholds; falls back to monthly FEDFUNDS if DFF is absent), with
  hysteresis (risk_off on above VIX 28, off only below 25), the as-of date of each input,
  staleness warnings (VIX > 4 days, DFF > 7), distance to each trigger, a 180-day history
  strip and a flag when nowcast != official. `refresh()` incrementally re-pulls the last
  weeks of VIX (Yahoo) and DFF / FEDFUNDS (FRED, needs FRED_API_KEY) — each source isolated,
  an empty result counts as failure, errors are recorded in data/regime_monitor_state.json
  (machine-specific; gitignore it). The backend refreshes in a background thread on startup
  (at most hourly) and the panel has a Refresh button. The nowcast never changes the
  official regime, the Simulator's regime selection, or the edge statistics.
- Edge stats (enrichment.py): monthly + daily OLS per regime. Rate nodes
  (fed_rate, yield_10y, yield_2y) use level changes in percentage points; every
  other node uses % change — percent-changes of a yield near 0% are meaningless.
  Monthly lag = round(lag_days/21) months (0 = same-month), stored as ~days.
  edge_stats PK is (source, target, lag_days, freq, regime); db.init_db() rebuilds
  an older table with the legacy 3-column PK (which made each regime overwrite the
  last). After any change to enrichment, run `python -m graph.enrichment`.
- Proxy drivers (enrichment.PROXY_DRIVERS = {fed_rate: yield_2y}): edges starting at fed_rate
  are regressed on yield_2y changes and the beta is multiplied by the measured pass-through
  (monthly beta of d yield_2y on d fed_rate; falls back to 1.0 if n < 60 or R2 < 0.10). The
  proxy is an assumption, flagged in edge_stats.`driver`, the simulator (`proxy_hops`, violet "proxy" tag) and Validation ("via yield_2y"). Not used when the target is the proxy itself.
  Adding the `driver` column rebuilds edge_stats: re-run `python -m graph.enrichment`, then
  the backtest, and restart the backend.
- Series aliases (enrichment.SERIES_ALIASES, STAND_IN_SERIES): nodes with no series of their own are
  MEASURED AS a series where their sign convention matches (concept up = series up): fed_dot_plot,
  fomc_2026_hike_cycle, fomc_2027_cut_removal = yield_2y; yen_carry_trade = usdjpy; hbm_memory_market =
  equal-weight index of micron/sk_hynix/samsung (each rebased to 100). Aliases of rate series are
  rate nodes (pp / bps). _load_series builds them, so enrichment, backtest, simulator sigmas and
  coverage all see them. Every edge touching one is flagged in edge_stats.driver ("yield_2y",
  "target:yield_2y"; "; "-joined), shown as "via ..." / "target ≈ ..." in Validation and a "proxy"
  tag in the Simulator. An edge between a node and its own component is skipped in enrichment (it
  would regress a series on itself) and carries the move one-for-one in the simulator. Not aliased
  on purpose: ai_capex_cycle (its stocks sit inside sec_tech, so edges would "validate" mechanically)
  and nodes whose sign convention may differ from the proxy. lng_market is mapped to TTF=F (Dutch
  gas; flagged via STAND_IN_SERIES). New real series in ingest.py: ecb (ECBDFR), us_cpi_energy_component
  (CPIENGSL), japan_cpi (JPNCPIALLMINMEI, may fail to load); run `python -m data.ingest` for them.
- GPR index (data/gpr.py): the Caldara-Iacoviello Geopolitical Risk index is a manual download
  (not on FRED) from matteoiacoviello.com/gpr.htm; put the monthly .xls in backend/data/gpr/ and run
  `python -m data.gpr` then `python -m graph.enrichment`. Stored as macro series "GPR" (monthly,
  since 2000, pct-change like any non-rate node) and mapped to the mideast_geopolitical_risk node
  via ingest.LOCAL_MAP (MACRO_MAP = FRED_MAP + LOCAL_MAP is what enrichment/coverage/simulator
  read). It is the GLOBAL index standing in for a Middle-East node: an assumption. Bad or short
  files are rejected with a message; nothing is written. Monthly only, so no daily betas.
- Simulator: BFS from the shocked node; at each hop change *= beta * 0.8
  (dampening is a heuristic; tested and NOT tunable — multi-hop chains show no
  out-of-sample skill for any damping value. Results carry reliability: direct /
  chained (UI "chain" tag, indicative only) / guess ("est.")). Shocks are entered in natural units
  (bps for rate nodes, % for the rest) and propagated in the same native units the
  betas were estimated in. Only monthly betas are used, and a beta must pass a
  quality gate (simulator.beta_gate: R2 >= 0.02, n >= 20 and slope |t| >= 2, plus sign agreeing
  with the edge direction; the t test makes the bar rise as n falls, so small regime samples need a
  much higher R2. The live simulator, the point-in-time backtest and coverage all use beta_gate), else the
  flagged fallback (direction x 0.10 x sigma_target/sigma_source) is used. Each result reports its own unit
  (% or bps), `fallback_hops` and `empirical`; the UI shows "est." for fallbacks.
- Multi-shock scenarios (simulator.simulate_scenario, POST /simulate/scenario; portfolio
  /portfolio/shock also takes `shocks`): several simultaneous shocks are propagated
  separately and ADDED per node (betas are linear). Each shock is an extra independent
  move, so if one shock also reaches another shocked node, that node's total includes
  both; `linked_shocks` flags this. Each result lists per-shock `contributions`. The
  Simulator and Portfolio tabs have "+ Add a simultaneous shock" rows.
- Portfolio shock (portfolio.py): holdings (ticker, value) map to nodes via
  data/ticker_map.json or an explicit node override. Equity-like holdings take the
  node's simulated return; bond holdings carry a duration (P&L% = -duration x yield
  change). Each line reports its causal path and whether it is empirical; est_share
  is the share of gross P&L resting on guessed betas. Unmapped holdings and holdings
  with no modelled path are reported, never dropped ("no path" is not "safe").
- P&L attribution (portfolio_shock -> `attribution`, shown in the Portfolio tab): every
  holding's P&L is split by the shock that caused it (`by_shock`, sums exactly to total
  P&L) and by the graph links its path uses (`by_edge`, "P&L carried through the link").
  A multi-hop path's P&L is counted on every link of that path, so links are compared,
  not summed. Clicking a link highlights it on the graph.
- Portfolio replay (portfolio_replay.py, POST /portfolio/replay, Portfolio tab "Historical
  replay"): runs the backtest episodes on the user's holdings — predicted P&L (point-in-time
  betas, 2 hops) vs realised P&L from each holding's mapped node over the window (a price
  proxy, not the ticker's own history). Reports like-for-like realised, realised "outside the
  model" (holdings with no modelled path: loss the graph was blind to), a sign hit count, and
  skipped holdings (no data in window).
- Reverse stress test (reverse_stress.py, POST /portfolio/reverse-stress, Portfolio tab):
  "which single move loses X% of the portfolio?" For every node with data, P&L per σ is
  measured with a 2σ probe (default max 2 hops, the depth the backtest supports) and
  scaled linearly, giving the required shock in the node's unit and in σ with a
  plausible / severe (>2σ) / extreme (>3.5σ) tag, plus each node's loss from a 3σ move.
  Moves needing a >100% fall are counted as unreachable. Target figures are approximate
  (the simulator drops impacts <0.001). Unmodelled tickers are listed, not assumed safe.
  "use as shock" copies a result into the forward test.
- Events tab: search box, event-type filter chips and a newest/oldest-first toggle (default
  newest first, by date).
- AI tab review step: everything is editable before commit — event type/date/label/description,
  affected-node chips (✕ removes), each new node's label/type/description, each new edge's
  label/direction/lag/confidence/notes — and nodes/edges can be removed. Removing a new node
  also removes edges and affected-node entries that reference it (and says so). "Reset edits"
  restores the parsed JSON; the commit button reads "Commit edited version" once changed. Event
  dates are checked as YYYY-MM-DD. The committed payload is the edited one. Reasoning is read-only.
- Undo/redo (useUndo.js, ⌘/Ctrl+Z, Shift+⌘/Ctrl+Z, header buttons): node moves,
  Auto-layout (runs in place, no reload) and node/edge edits (label, description,
  notes, direction, confidence, lag, regimes — undo PATCHes the old values back).
  Not covered: colour edits and AI-ingestion commits. History is per session.
- Backtest (backtest.py): everything point-in-time — a month is predicted only from
  betas fitted on strictly earlier months (min 60 training months). Edge-level:
  out-of-sample R² vs. the expanding mean, sign hit rate (z vs. coin flip), beta
  sign flips, sign vs. stated direction, regime-matched-beta lift; verdict
  validated / weak / fails. Episode-level: replays Lehman, 2018 Q4, COVID, 2022
  hikes/long-end surge and SVB through the full simulator using only betas known
  before each episode. Source shocks are the realised source move over the window.
  The Validation tab shows the results (run/re-run button, edge table, episode
  replays; clicking an episode card highlights every affected node on the graph; a hop-depth
  table shows skill by path length — typical 1-hop paths beat predicting nothing, 2-3 hop chains do not) and the Inspector shows a validated/weak/fails badge on each edge.
- Sidebar: drag the handle to resize (width saved in localStorage, double-click to
  reset); the tab strip scrolls with ‹ › arrows when tabs overflow.
- Hub layout (hubLayout.js, "◎ Hub layout" button, undoable): hubs = best-connected ~12% of
  nodes (min 6 neighbours), spread apart so their rings never overlap; every other node sits
  on concentric rings around its most-connected hub, angled toward the other hubs it links
  to. Tunables are constants at the top of the file. Auto-layout (force-directed) remains.
- Positions persist in localStorage. With nothing saved (first run / Auto-layout) a
  one-off force-directed layout runs and is saved; afterwards new nodes are placed
  near neighbours and existing positions are never re-laid-out.

## Run
- One terminal: ./start.sh (or .\start.ps1 on Windows)
- Backend only: cd backend && source venv/bin/activate && uvicorn api.main:app --reload
- Frontend only: cd frontend && npm run dev
- Re-ingest data: cd backend && python -m data.ingest   (node ids after it reload only those nodes)   (add node ids, e.g. `python -m data.ingest hy_spreads`, to reload only those)
- Re-enrich edges: cd backend && python -m graph.enrichment
- Coverage report: cd backend && python -m graph.coverage
- Walk-forward backtest: cd backend && python -m graph.backtest  (writes
  data/backtest_results.json, served at GET /backtest; POST /backtest/run re-runs it)
- Validate: cd backend && python validate_data.py
- Endpoint list: open http://localhost:8000/docs (don't duplicate it here)

## Known issues / data caveats
- yield_2y now comes from FRED DGS2 (ingest.py); re-run ingest, then enrichment.
- Most edges still lack empirical betas (an edge needs price/macro data on BOTH
  ends) and use the flagged fallback; coverage is the main limit on reach.
- hy_spreads is now FRED BAA10Y (Moody's Baa yield minus the 10y Treasury, in pp, full history),
  a stand-in for high-yield spreads: it is investment-grade-ish and moves less than HY OAS. It
  replaced the HYG ETF price, which moves opposite to spreads and made every edge from the node
  contradict its stated direction. To switch an existing DB over run `python -m data.ingest hy_spreads`
  (this also deletes the old HYG rows, which would otherwise take precedence), then enrichment and
  the backtest. A HYG holding now maps to it as a bond (duration 3.5 in ticker_map.json, approximate;
  P&L is understated because a Baa move is smaller than an HY move). FRED's exact ICE BofA HY series
  has only ~3 years of free history, too short to backtest.
- fed_rate is a sparse step series (flat most months). Its edges are therefore measured
  on yield_2y changes (see Proxy drivers); some still fail the gate even then. Policy
  *surprises* would model it better.
- The fallback beta is standardised (0.10 sigma_target per sigma_source), so it is
  unit-aware, but it is still a guess: "est." results are placeholders, not forecasts.

## Planned (not started)
- Nothing queued. Ideas: a true credit-spread series for hy_spreads, policy-surprise series
  for fed_rate, more price/macro coverage so fewer edges rest on the 0.10 fallback
  (`python -m graph.coverage` lists the gaps), regime-aware betas only once they beat
  all-history betas out of sample (the backtest says they do not yet).
- Risk-desk layer: forward shocks, multi-shock, reverse stress, P&L attribution and historical replay are all built.
