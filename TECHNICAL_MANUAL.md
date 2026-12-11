# INCIDENCE — Technical Manual

This manual describes how INCIDENCE works internally: the data model, how edge statistics are
estimated, how the simulator propagates shocks, how the backtest validates the model, and how the
portfolio tools are built. For how to *use* the tool, see the [User Manual](../UserGuide.md).

> **Do not hard-code counts.** The graph is open-ended: nodes, edges and events are added continuously
> through the AI tab. Read counts from `GET /summary` or the JSON files, not from documentation.

**Contents**
1. [Architecture](#1-architecture)
2. [Repository layout](#2-repository-layout)
3. [Data model](#3-data-model)
4. [Data ingestion](#4-data-ingestion)
5. [Edge enrichment](#5-edge-enrichment)
6. [Regimes](#6-regimes)
7. [The simulator](#7-the-simulator)
8. [Validation (backtest)](#8-validation-backtest)
9. [Portfolio tools](#9-portfolio-tools)
10. [API reference](#10-api-reference)
11. [Frontend](#11-frontend)
12. [Configuration constants](#12-configuration-constants)
13. [Extending the system](#13-extending-the-system)
14. [Design decisions and known limitations](#14-design-decisions-and-known-limitations)

---

## 1. Architecture

```mermaid
flowchart LR
    subgraph Sources
        Y[Yahoo Finance]
        F[FRED]
        G[GPR file]
    end
    subgraph Backend["Backend (FastAPI, Python)"]
        I[data.ingest / data.gpr] --> D[(DuckDB: prices, macro)]
        D --> E[graph.enrichment]
        J[nodes / edges / events JSON] --> E
        E --> S[(edge_stats)]
        S --> SIM[graph.simulator]
        S --> BT[graph.backtest]
        D --> BT
        SIM --> PF[portfolio / reverse_stress / portfolio_replay]
        BT --> R[backtest_results.json]
        D --> RM[graph.regime_monitor]
    end
    Y --> I
    F --> I
    G --> I
    Backend -- REST/JSON --> FE["Frontend (React, Cytoscape.js)"]
```

- **JSON files are the source of truth for the graph** (nodes, edges, events). They are edited by hand
  or through the Inspector and AI tab, and are loaded into NetworkX.
- **DuckDB holds time series and measured statistics.** `prices` and `macro` are raw history;
  `edge_stats` is derived and can always be rebuilt with `python -m graph.enrichment`.
- **Statistics are measured once, then reused.** The simulator, backtest and portfolio tools read
  `edge_stats` and the series tables; they do not refit on every request (the backtest is the exception:
  it refits point-in-time by design).
- **Stack:** Python 3.11, FastAPI, NetworkX, DuckDB, pandas, NumPy, yfinance, fredapi; React (Vite),
  Cytoscape.js, TailwindCSS v3, Recharts.

---

## 2. Repository layout

```
backend/
  api/main.py               FastAPI application (all endpoints)
  data/
    nodes.json edges.json events.json     the graph (source of truth)
    ticker_map.json                       ticker -> node (and duration for bond funds)
    db.py                                 DuckDB schema and connection
    ingest.py                             Yahoo / FRED loaders and node -> series maps
    gpr.py                                Geopolitical Risk index loader
    market_data.duckdb                    prices, macro, edge_stats (generated)
    backtest_results.json                 backtest output (generated)
    regime_monitor_state.json             nowcast refresh state (generated; gitignore it)
  graph/
    loader.py queries.py                  graph loading and path queries
    enrichment.py                         edge statistics, proxies, aliases
    regimes.py regime_tagger.py           regime definition and per-edge tagging
    regime_monitor.py                     daily regime nowcast and refresh
    simulator.py                          shock propagation, quality gate, reliability
    backtest.py                           walk-forward validation
    portfolio.py reverse_stress.py portfolio_replay.py
    coverage.py sign_review.py            diagnostics (CLI)
frontend/src/
  api/client.js                           fetch wrappers for every endpoint
  App.jsx useUndo.js hubLayout.js
  components/                             GraphCanvas, NodeInspector, PathFinder, EventPanel,
                                          AIIngestion, Simulator, Portfolio, Validation,
                                          RegimeMonitor, MiniChart, TabBar
docs/                                     logo, screenshots, this manual
start.sh start.ps1                        one-terminal launchers
CLAUDE.md                                 working notes for contributors and coding assistants
```

---

## 3. Data model

### Graph files

```jsonc
// Node
{ "id": "spx", "label": "S&P 500", "type": "market", "description": "..." }
//   type: actor | market | indicator | sector

// Edge
{ "source": "fed_rate", "target": "yield_2y", "direction": 1,   // +1 or -1
  "label": "...", "lag_days": 5, "confidence": 3,                // confidence 1-3
  "magnitude": "...", "notes": "...",
  "regimes": ["hiking"] }          // empty or missing = active in all regimes

// Event
{ "id": "...", "label": "...", "date": "2026-03-01", "type": "...",
  "description": "...", "affected_nodes": ["..."], "primary_direction": 1 }
```

`direction` and `confidence` are the author's judgement; everything else about an edge is *measured*
and stored separately in `edge_stats`. Duplicate `(source, target)` edges are tolerated by the backtest
(it de-duplicates) but should be removed.

### DuckDB tables

| Table | Columns | Notes |
|-------|---------|-------|
| `prices` | `node_id, date, close` (PK node_id, date) | Yahoo series, adjusted close |
| `macro` | `series_id, date, value` (PK series_id, date) | FRED series and the GPR index, keyed by series id |
| `edge_stats` | `source, target, lag_days, freq, regime, correlation, beta, r_squared, n_obs, driver, computed_at` | PK `(source, target, lag_days, freq, regime)`; `freq` is `daily` or `monthly`; `regime` is `all` or a regime name; `driver` is non-null when the edge was measured on a stand-in |

`db.init_db()` rebuilds `edge_stats` automatically when an older layout is detected (a legacy 3-column
primary key, or a missing `driver` column). Re-run enrichment afterwards.

A node's series is looked up in `prices` first, then in `macro` through the node → series map.

### `ticker_map.json`

```jsonc
{ "SPY": { "node": "spx", "note": "S&P 500 ETF" },
  "TLT": { "node": "yield_30y", "duration": 17.0, "note": "..." } }   // duration => bond-like P&L
```

---

## 4. Data ingestion

`backend/data/ingest.py` defines three maps:

| Map | Meaning |
|-----|---------|
| `YFINANCE_MAP` | node id → Yahoo ticker (writes to `prices`) |
| `FRED_MAP` | node id → FRED series id (writes to `macro`) |
| `LOCAL_MAP` | node id → series loaded from a local file (currently the GPR index) |

`MACRO_MAP = {**FRED_MAP, **LOCAL_MAP}` is what enrichment, coverage and the simulator use to find a node's
macro series.

- `python -m data.ingest` reloads everything; `python -m data.ingest hy_spreads ecb` reloads only the named
  nodes. Loading a node through FRED also deletes any old `prices` rows for it, because `prices` takes
  precedence when both exist.
- A failing series prints an `ERR` line and the run continues.
- `python -m data.gpr [file]` parses the monthly Caldara–Iacoviello GPR file (`.xls`, `.xlsx` or `.csv`;
  columns `month` and `GPR`), keeps months since the start date, checks it has at least 120 rows, and replaces
  the `GPR` series in `macro`. A bad file is rejected with a message and nothing is written.
- Rate-like series (yields, spreads, policy rates) are flagged in `RATE_NODES` (see 5.1).

---

## 5. Edge enrichment

`python -m graph.enrichment` measures every edge and writes `edge_stats`.

### 5.1 Change definition
Series are resampled and converted to *changes*:

- **Rate nodes** (`RATE_NODES`: Fed funds, yields, real yield, yield curve, credit spread, ECB rate and
  aliases of rate series) use **differences in percentage points**. A percent change of a yield near 0%
  is meaningless.
- **Every other node** uses **percent change** (a decimal return).

These are the node's *native units*. Betas, σ, shocks and results all live in native units (shock input
converts bps or % to pp or decimal by dividing by 100).

### 5.2 Regression
For each edge, at each of `daily` and `monthly` frequency, and for the full history (`all`) and each regime:

- **Monthly:** month-end resample, change, shift the source by `lag_months = round(lag_days / 21)`
  (0 means same month), inner-join with the target.
- **Daily:** business-day resample, change, shift by `lag_days`.
- **OLS slope and fit:** `beta = cov(x, y) / var(x)`, `r = corr(x, y)`, `R² = r²`, `n` = observations.
  A regression needs at least `MIN_OBS` (30) observations.
- For a regime, only months whose month-end regime matches are included.
- The stored `lag_days` for monthly rows is `lag_months × 21`.

The simulator uses **monthly rows only**, so its betas share the return definition used for σ.

### 5.3 Proxy drivers
Edges whose source is `fed_rate` are measured on the changes of `yield_2y` (`PROXY_DRIVERS`), because the
policy rate is a step series that is flat most months. The stored beta is multiplied by a measured
**pass-through**: the monthly beta of `Δyield_2y` on `Δfed_rate`, used only if at least `PASSTHROUGH_MIN_N`
(60) months support it, R² is at least `PASSTHROUGH_MIN_R2` (0.10), and the beta is in (0, 1.5]; otherwise
pass-through is 1.0. The backtest recomputes pass-through point-in-time. The proxy is skipped when the
target *is* the proxy.

### 5.4 Series aliases and stand-ins
`SERIES_ALIASES` lets a concept node be **measured as** an existing series, when the node's sign convention
matches ("concept up = series up"):

| Node | Alias |
|------|-------|
| `fed_dot_plot`, `fomc_2026_hike_cycle`, `fomc_2027_cut_removal` | `yield_2y` |
| `yen_carry_trade` | `usdjpy` |
| `hbm_memory_market` | equal-weight index of `micron_stock`, `sk_hynix_stock`, `samsung_stock`, each rebased to 100 |

An alias of a single rate series is itself a rate node. `_load_series` builds aliases on demand (and returns
nothing if a component is missing), so enrichment, the backtest, simulator σ and coverage all see them.
`STAND_IN_SERIES` flags nodes that have a series of their own that only approximates the concept
(`lng_market` → TTF gas; `hy_spreads` → `BAA10Y`).

`overlaps(a, b)` is true when one end is, or is built from, the other. Such an edge is skipped in enrichment
(it would regress a series on itself) and carries the move one-for-one in the simulator.

Deliberately **not** aliased: nodes whose sign convention might differ from the proxy, and nodes whose proxy
would overlap the target mechanically (`ai_capex_cycle`, whose stocks sit inside the tech sector).

### 5.5 Flagging
`proxy_note(source, target)` builds the text stored in `edge_stats.driver`: the source-side series name,
and `target:<series>` for a target-side stand-in, joined with `; `. The UI shows it as "via …" /
"target ≈ …", and the simulator counts such hops as `proxy_hops`.

---

## 6. Regimes

### 6.1 Definition (`regimes.py`)
Each month is classified from month-end Fed funds (FEDFUNDS) and VIX, in priority order:

| Regime | Rule |
|--------|------|
| `risk_off` | VIX > 28 |
| `zirp` | Fed funds < 0.50% |
| `hiking` | 3-month change in Fed funds > +0.25 pp |
| `easing` | 3-month change < −0.25 pp |
| `normal` | otherwise |

### 6.2 Edge tagging (`regime_tagger.py`)
An edge is tagged active in a regime when its regime R² is at least 1.25 × its `all` R² and the regime slice
has at least 20 observations. No data, or no regime clearing the bar, leaves `regimes` empty (active
everywhere). Manually set tags are preserved by default. Tags only control canvas fading.

### 6.3 Regime monitor (`regime_monitor.py`)
The official regime is month-end and lags. The monitor adds a **daily provisional nowcast** from the latest
VIX close and the daily Fed funds rate (`DFF`; it falls back to monthly FEDFUNDS if absent), with the same
thresholds plus:

- **Hysteresis:** `risk_off` starts above VIX 28 and ends only below 25 (`VIX_EXIT`), to avoid flicker.
- **Staleness warnings:** VIX older than 4 days, DFF older than 7.
- **Divergence flag** when the nowcast differs from the official regime; distance to each trigger; a
  180-day history.
- **Refresh:** `refresh()` incrementally re-pulls the last weeks of VIX (Yahoo) and DFF / FEDFUNDS (FRED).
  Each source is isolated; an empty result counts as a failure, and errors are written to
  `data/regime_monitor_state.json`. The backend refreshes in a background thread at startup (at most
  hourly).

The nowcast never changes the official regime, the simulator's regime selection or any edge statistic.

---

## 7. The simulator

`graph/simulator.py`: `simulate_shock` (one shock) and `simulate_scenario` (several).

### 7.1 Algorithm
Breadth-first search from the shocked node. At each hop:

```
new_impact = impact × beta × DAMPEN_PER_HOP        (DAMPEN_PER_HOP = 0.8)
new_lag    = lag + edge_lag
```

- The search stops at `MAX_HOPS` (10) or when `|impact| < MIN_IMPACT` (0.001), and respects the Reach
  setting (the UI default is 2).
- For each node, **only the strongest path is kept** (largest |impact|); paths are not summed.
- Results carry: impact (native units), unit, lag, path, average confidence, hop count, `via`,
  `fallback_hops`, `proxy_hops`, and a reliability tag.

### 7.2 Units
A shock is entered in natural units (bps for rate nodes, % otherwise) and converted to the node's native unit
(`/100`). σ is the standard deviation of the node's monthly native changes (`get_node_sigmas`, served at
`/node-sigmas`). `shock_std` (a multiple of σ) is also accepted.

### 7.3 Beta selection and the quality gate
`_load_betas(regime, directions)` takes, per `(source, target)`, the best monthly row: first the requested
regime, then `all`; highest R² first. A row is usable only if:

1. `beta_gate(R², n)` passes: `n ≥ 20`, `R² ≥ 0.02`, and the slope t-statistic
   `t = √(R² (n − 2) / (1 − R²)) ≥ 2.0`. The R² floor binds at large n; the t floor at small n
   (at n = 20, R² must be about 0.18).
2. The beta's sign matches the edge's stated `direction`.

If no row qualifies, the **fallback** is used:

```
beta = FALLBACK_BETA × (σ_target / σ_source) × direction        FALLBACK_BETA = 0.10
```

— a 1σ source move gives a 0.10σ target move. Where an end has no σ, the raw 0.10 is used. If the two ends
`overlap`, the link is one-for-one (`beta = direction`).

### 7.4 Reliability tags

| Tag | Condition |
|-----|-----------|
| `direct` | 1 hop and no fallback beta |
| `chained` (UI "chain") | 2+ hops and no fallback beta |
| `guess` (UI "est.") | at least one fallback hop |

`proxy_hops > 0` adds the "proxy" tag.

### 7.5 Multiple shocks
`simulate_scenario` runs each shock separately and **adds** the impacts per node (the model is linear).
A node that is itself shocked and also reached by another shock gets both (`linked_shocks` flags this). Each
result lists per-shock `contributions`.

### 7.6 Damping is a convention
Tests of damping values found no setting that gives multi-hop chains out-of-sample skill, so 0.8 is a fixed
convention, not a tuned parameter, and chained results are labelled indicative.

---

## 8. Validation (backtest)

`python -m graph.backtest` (or `POST /backtest/run`) writes `data/backtest_results.json`, served by
`GET /backtest`. Everything is **point-in-time**: a month is predicted using only betas fitted on strictly
earlier months.

### 8.1 Edge-level walk-forward
For each edge (monthly, lag as stated): training window of at least `MIN_TRAIN` = 60 months, then each later
month is predicted as `beta_train × source_change`. At least `MIN_OOS` = 36 out-of-sample months are needed
for a verdict. Metrics:

| Field | Definition |
|-------|------------|
| `oos_r2` | `1 − Σ(real − pred)² / Σ(real − expanding mean)²`; the benchmark is the mean of the training targets |
| `hit_rate`, `hit_z` | share of months with the right predicted sign; `z = (hits − n/2) / √(n/4)` vs a coin flip |
| `hit_big` | hit rate when `|source change|` is in the top quartile of the training history (needs ≥ 8 cases) |
| `corr` | correlation between predictions and realised changes |
| `beta_median`, `beta_last`, `beta_flips` | median and latest fitted beta; number of sign changes across fits |
| `sign_ok` | `beta_median × direction > 0` |
| `oos_r2_regime`, `regime_lift`, `regime_coverage` | same test with a regime-matched beta (used when ≥ `MIN_REGIME_TRAIN` = 20 same-regime months exist, else the all-history beta), the change in OOS R² versus all-history, and the share of months that used it |

**Verdict:**

```
validated  if  oos_r2 ≥ 0.02  and  hit_z ≥ 1.645  and  sign_ok
weak       elif oos_r2 > 0     and  sign_ok
fails      otherwise
```

Note the walk-forward edge test fits a plain all-history beta at each step; `beta_gate` is applied in the
point-in-time betas used by the episode and hop-depth tests (8.2, 8.3), which mirror the live simulator.

### 8.2 Episode replays
`EPISODES` are fixed windows: the 2008 panic (VIX, 2008-09 to 2008-10), 2018 Q4 (VIX), COVID (VIX,
2020-02 to 2020-03), the 2022 hiking cycle (2-year yield), the 2022 long-end surge (10-year yield) and the
2023 SVB stress (2-year yield). The source shock is the *realised* source move over the window; the full
simulator is run with point-in-time betas (`_pit_betas`, gated, with point-in-time proxy pass-through) and
compared with realised target moves: overall and empirical-only hit rates, per-hop results and the correlation
of predicted and realised.

### 8.3 Hop-depth skill
For paths of 1, 2 and 3 hops, a path's prediction is the product of its point-in-time betas times
`DAMPEN_PER_HOP ** (hops − 1)` (the first hop is left undamped; the live simulator damps every hop, see 14). `skill = 1 − MSE(model) / MSE(predict zero)`; the table reports the median per-path skill ("typical"),
the share of paths with skill above 0, paths and observations. The median is used because pooled skill is
dragged around by a few outlier paths.

### 8.4 Aggregates
The summary also reports the median OOS R², the number of edges with contradicting signs, the validation rate
by confidence score, and the regime layer's median lift and the share of edges it improved.

### 8.5 Diagnostics
- `python -m graph.coverage` — edges with data at both ends, with monthly stats, passing the gate, rejected,
  plus the nodes blocking the most edges.
- `python -m graph.sign_review` — lists edges whose measured sign contradicts the stated direction, grouped
  by a heuristic (*likely flip*, *check by hand*, *data issue* for stand-in edges, *unstable* if the sign
  flipped, *no evidence* if `|corr| < 0.10`). It never edits `edges.json`.

---

## 9. Portfolio tools

### 9.1 Portfolio shock (`portfolio.py`)
Each holding maps to a node via `ticker_map.json` or an explicit node. The shock is simulated, then:

- **Equity-like node:** `P&L% = simulated native return`.
- **Rate node (bond holding with duration):** `P&L% = −duration × Δyield` (Δ in pp divided by 100).
  A holding on a rate node with no duration gets status `needs_duration`.

Rows report the causal path, whether it is empirical, fallback hops and lag. **`est_share`** is the share of
gross P&L resting on fallback betas. Holdings that are unmapped, unreachable (`no_path`) or lacking a shock
size are reported, never dropped.

### 9.2 Attribution
Every holding's P&L is split two ways:
- **`by_shock`:** by the shock that caused it. Sums exactly to total P&L.
- **`by_edge`:** by the graph links on its path ("P&L carried through the link"). A multi-hop path's P&L is
  counted on **every** link it uses, so links are comparable but **not additive**.

### 9.3 Reverse stress test (`reverse_stress.py`)
For every node with data, P&L per σ is measured with a probe of `PROBE_SD` = 2σ and scaled linearly (betas
are linear). The required shock for a target loss is reported in native units and in σ, tagged *plausible*
(≤ 2σ), *severe* (≤ 3.5σ) or *extreme* (> 3.5σ), together with each node's loss from a 3σ move. Moves needing
more than a 100% fall are counted as unreachable. Targets are approximate (about ±5%) because the simulator
drops impacts below 0.001. Depth defaults to 2 hops.

### 9.4 Historical replay (`portfolio_replay.py`)
Runs the backtest episodes on the user's holdings: predicted P&L (point-in-time betas) versus realised P&L,
taken from each holding's mapped node over the window (a price proxy, not the ticker's own history). Reports
like-for-like realised P&L, realised P&L *outside the model* (holdings with no modelled path), a sign-hit count,
and holdings skipped for lack of data in the window.

---

## 10. API reference

Interactive documentation: <http://localhost:8000/docs> (FastAPI/OpenAPI). Summary:

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/summary` | node, edge and event counts and breakdowns |
| GET | `/nodes`, `/nodes/{id}`, `/nodes/{id}/neighbours` | nodes and adjacency |
| PATCH | `/nodes/{id}` | edit a node (writes `nodes.json`) |
| GET | `/edges` | edges |
| PATCH | `/edges/{source}/{target}` | edit an edge (writes `edges.json`) |
| GET | `/graph` | graph payload for the canvas |
| GET | `/paths` | causal paths between two nodes |
| GET | `/events`, `/events/{id}` | events |
| GET | `/edge-stats`, `/edge-stats/{source}/{target}` | measured statistics |
| GET | `/prices/{node}`, `/prices/{node}/window` | price history, and indexed windows around an event |
| GET | `/regime/current`, `/regime/history` | official regime |
| GET | `/regime/monitor`, POST `/regime/refresh` | nowcast and refresh |
| POST | `/regime/auto-tag` | re-run the regime tagger |
| GET | `/node-sigmas` | σ, unit and examples per node |
| POST | `/simulate`, `/simulate/scenario` | single and multi-shock simulation |
| GET | `/portfolio/ticker-map` | ticker mapping |
| POST | `/portfolio/shock`, `/portfolio/reverse-stress`, `/portfolio/replay` | portfolio tools |
| GET | `/backtest`; POST `/backtest/run` | read and re-run validation |
| GET | `/ai/context`; POST `/ai/commit-event` | AI ingestion |

---

## 11. Frontend

React with Vite; Cytoscape.js for the canvas; Recharts for price charts. `api/client.js` wraps every endpoint.

- **Layout:** `GraphCanvas.jsx` holds the canvas, the layout buttons, colours and the regime badge
  (`RegimeMonitor.jsx`). `hubLayout.js` implements the hub-and-orbit layout: hubs are the best-connected
  ~12% of nodes (minimum 6 neighbours), spread apart by a force step so their rings never overlap, and every
  other node sits on concentric rings around its most-connected hub, angled toward the other hubs it links
  to. Tunables are constants at the top of the file.
- **Positions** persist in `localStorage`. With nothing saved, a one-off force-directed layout runs and is
  saved; afterwards new nodes are placed near neighbours and existing positions are never re-laid-out.
- **Undo/redo** (`useUndo.js`): node moves, layouts and node/edge edits (the undo PATCHes the old values back).
- **Tabs:** Inspector, Paths, Events, AI, Sim, Portfolio, Validation; the `TabBar` scrolls with arrows when
  they overflow. The sidebar width is saved in `localStorage` (double-click the handle to reset).
- **Validation.jsx** renders `backtest_results.json`: summary cards, hop-depth table, an edge table with
  search, verdict and sign filters, an episode view, and the glossary.
- **AIIngestion.jsx** parses a pasted proposal into an editable state (event, nodes, edges); removing a new
  node cascades to edges and affected-node entries that reference it; the committed payload is the edited one.

---

## 12. Configuration constants

| Constant | Value | File |
|----------|-------|------|
| `DAMPEN_PER_HOP` | 0.8 | `simulator.py` |
| `FALLBACK_BETA` | 0.10 (× σ ratio) | `simulator.py` |
| `MAX_HOPS`, `MIN_IMPACT` | 10, 0.001 | `simulator.py` |
| `MIN_BETA_R2`, `MIN_BETA_N`, `MIN_BETA_T` | 0.02, 20, 2.0 | `simulator.py` |
| `MIN_OBS` (enrichment regression) | 30 | `enrichment.py` |
| `PASSTHROUGH_MIN_N`, `PASSTHROUGH_MIN_R2` | 60, 0.10 | `enrichment.py` |
| `MIN_TRAIN`, `MIN_OOS`, `MIN_REGIME_TRAIN` | 60, 36, 20 | `backtest.py` |
| `R2_CUTOFF`, `HIT_Z_CUTOFF` | 0.02, 1.645 | `backtest.py` |
| `VIX_THRESHOLD`, `ZIRP_THRESHOLD`, `HIKE/EASE_DELTA_THRESHOLD` | 28, 0.50, ±0.25 | `regimes.py` |
| `R2_LIFT_THRESHOLD`, tagger `MIN_OBS` | 1.25, 20 | `regime_tagger.py` |
| `VIX_EXIT`, `STALE_VIX_DAYS`, `STALE_DFF_DAYS`, `REFRESH_MIN_GAP` | 25, 4, 7, 60 min | `regime_monitor.py` |
| `PROBE_SD`, `SEVERE_SD`, `EXTREME_SD` | 2.0, 2.0, 3.5 | `reverse_stress.py` |
| `STRONG_CORR`, `WEAK_CORR` | 0.20, 0.10 | `sign_review.py` |

Changing a threshold that affects measured statistics requires re-running enrichment and the backtest.

---

## 13. Extending the system

**Add a node or edge.** Edit `nodes.json` / `edges.json`, use the Inspector, or use the AI tab. Keep the schema
above. Run `python validate_data.py` to check references.

**Give a node data.** Add it to `YFINANCE_MAP` (Yahoo ticker) or `FRED_MAP` (FRED series), or `LOCAL_MAP` for a
file you load yourself. If the series is a rate or a spread (changes should be in percentage points), add the
node to `RATE_NODES` in `enrichment.py`. Run `python -m data.ingest <node_id>`, then enrichment and the
backtest.

**Measure a concept node on a stand-in.** Add an entry to `SERIES_ALIASES` only if the concept's sign
convention matches the series (concept up = series up) and the series does not mechanically overlap the node's
targets. For a node with its own but approximate series, add it to `STAND_IN_SERIES` so its edges are flagged.

**Add a stress episode.** Add `(name, source_node, "YYYY-MM", "YYYY-MM")` to `EPISODES` in `backtest.py`.

**Add a ticker to the portfolio tab.** Add it to `ticker_map.json`; add `duration` for bond funds.

**Add an endpoint.** Add the route in `api/main.py` and a wrapper in `frontend/src/api/client.js`.

**After changing backend logic:** restart `uvicorn`. After changing statistics: ingest → enrichment →
backtest → restart.

---

## 14. Design decisions and known limitations

- **Linear, average, monthly.** Betas are OLS slopes on monthly changes. They do not capture non-linearity,
  jumps, volatility, convexity or option payoffs. Daily statistics are stored but not used by the simulator.
- **One variable per edge.** Each beta is a single-variable regression, so R² is low by nature; the quality gate
  and out-of-sample test, not the in-sample fit, decide what to trust.
- **The quality gate is a minimum.** `beta_gate` filters noise (including small samples through the
  t-statistic) but is not a proof of causation. It does not correct for testing many edges at once.
- **Multi-hop propagation is weak.** Out-of-sample skill is clear for one hop and fades by two to three, so
  chained results are indicative. The 0.8 damping is a convention.
- **Stand-ins are assumptions.** A validated stand-in edge validates the stand-in link. Credit spreads use the
  Baa spread, which is investment-grade-ish and partly built from the Treasury yield, so edges from Treasury
  yields into it hold partly by construction. The GPR index is global, not regional.
- **Coverage is structurally limited.** Most nodes that remain without data are actors and policy concepts with
  no price series; adding data cannot fix them.
- **Regime-matched betas do not yet beat all-history betas out of sample**, which is why "all" is the default.
- **Policy-rate edges** are measured on the 2-year yield. Policy *surprises*, not level changes, would model
  them better.
- **Portfolio replay uses node proxies**, not each ticker's own price history.
- **Directions and lags are author judgement**; the data tests them but cannot identify mechanisms.
- **Hop-depth damping differs slightly from the simulator.** The hop-depth test multiplies by
  `0.8 ** (hops − 1)`, the live simulator by `0.8 ** hops`. Aligning them changes the typical one-hop skill
  modestly and leaves the conclusion (one-hop paths beat predicting nothing; two- and three-hop paths do not)
  unchanged in testing.
- **No automated unit tests.** `backend/test_graph.py` is a smoke script that prints graph queries and
  `validate_data.py` checks the JSON references; the numerical modules are checked through the backtest and the
  diagnostics. Tests for `beta_gate`, the simulator and the alias logic would be a worthwhile contribution.
