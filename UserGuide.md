# INCIDENCE — User Manual

INCIDENCE is a causal map of the US financial market. Nodes are actors, markets,
indicators and sectors; arrows say which way one thing pushes another, after what delay, and
how confident the author is. Each arrow is measured against 25 years of market and macro data,
and those measurements are tested on data the model has not seen. On top of the map sit a
counterfactual shock simulator and a set of portfolio risk tools.

> **What it is, and what it is not.** INCIDENCE is a tool for *structured scenario thinking*:
> "if oil jumps 10%, what else moves, in which direction, and how much do I trust that?"
> It is not a forecasting model and not an options pricer. Every result carries a reliability
> label, and most of this manual is about how to read those labels. For how the numbers are
> computed, see the [Technical Manual](docs/TECHNICAL_MANUAL.md).

**Contents**
1. [Getting started](#1-getting-started)
2. [The interface](#2-the-interface)
3. [The seven tabs](#3-the-seven-tabs)
4. [Reading the numbers](#4-reading-the-numbers)
5. [Worked examples](#5-worked-examples)
6. [Keeping the data current](#6-keeping-the-data-current)
7. [Limits and good practice](#7-limits-and-good-practice)
8. [Troubleshooting](#8-troubleshooting)

---

## 1. Getting started

### Prerequisites
- Python 3.11 or newer
- Node.js 18 or newer
- A free FRED API key: <https://fred.stlouisfed.org/docs/api/api_key.html>

### Installation

```bash
git clone <repo-url>
cd causal-map

# Backend
cd backend
python -m venv venv
source venv/bin/activate          # Windows: venv\Scripts\activate
pip install fastapi uvicorn networkx duckdb pandas numpy yfinance fredapi python-dotenv \
            xlrd openpyxl         # xlrd/openpyxl are only needed to load the GPR file (below)

echo "FRED_API_KEY=your_key_here" > .env

python -m data.db                 # create the database
python -m data.ingest             # download price and macro history (takes a while)
python -m graph.enrichment        # measure every edge against the data
python -m graph.regime_tagger     # tag edges with the regimes they are active in
python -m graph.backtest          # walk-forward validation (feeds the Validation tab)
```

```bash
# Frontend (second terminal)
cd frontend
npm install
```

### Running

One terminal: `./start.sh` (Mac/Linux) or `.\start.ps1` (Windows). Or run the two halves yourself:

```bash
cd backend && source venv/bin/activate && uvicorn api.main:app --reload   # terminal 1
cd frontend && npm run dev                                                # terminal 2
```

Open <http://localhost:5173>. Every new terminal needs `source venv/bin/activate` before any
`python -m ...` command; a `ModuleNotFoundError` almost always means it was skipped.

### Optional: geopolitical risk data
The Middle East risk node is measured with the Caldara–Iacoviello Geopolitical Risk index, which
is a manual download. Get the monthly file from <https://www.matteoiacoviello.com/gpr.htm>, put it
in `backend/data/gpr/`, then run `python -m data.gpr` followed by `python -m graph.enrichment`.
It is the *global* index, used as a stand-in for a regional measure.

---

## 2. The interface

A sidebar with seven tabs sits on the left; the graph canvas fills the rest.

### The graph canvas
- **Nodes** are coloured by type: blue = actor, green = market, amber = indicator, purple = sector.
- **Arrows** are green for a positive link (A up → B up) and red for a negative one (A up → B down).
  Hover an arrow to see its label.
- **Navigate:** scroll to zoom, drag the background to pan, drag a node to move it. Positions are
  saved in your browser. Click a node to open it in the Inspector; click the background to clear
  any highlight.
- **Layout buttons**
  - **◎ Hub layout** — finds the best-connected nodes ("hubs"), spreads them apart, and rings the
    rest around their most-connected hub like electrons around a nucleus. Undoable.
  - **↺ Auto-layout** — a standard force-directed layout.
  - **⊞ Reset view** — fit everything on screen.
- **Undo / redo** (header buttons, or ⌘/Ctrl+Z and Shift+⌘/Ctrl+Z): node moves, layouts, and edits
  to nodes and edges. Not covered: colour changes and AI-tab commits.
- **Min edge confidence** slider (sidebar top): hides edges below the chosen confidence (1–3).
- **Sidebar width:** drag the handle to resize; double-click it to reset.
- **🎨 Colours** (bottom left): colours for node types, individual nodes, arrows and highlights.
  Saved in your browser.

### Regime badge and monitor
The badge in the top-left corner shows the official market regime (ZIRP, Hiking, Easing, Risk-off or
Normal) and when it began. **Click it** to open the regime monitor:

- **Month-end regime** — the official one, built from month-end Fed funds and VIX. It is what the
  edge statistics use, and it lags.
- **Nowcast** — a daily, provisional read from the latest VIX close and the daily Fed funds rate.
  It never changes the official regime or any statistic; treat it as an early warning.
- **Inputs and freshness** — the latest VIX and Fed funds values with their dates. An amber dot on the
  badge means a source is stale or the nowcast disagrees with the official regime.
- **Triggers** — how close VIX is to the risk-off threshold and how large the 3-month Fed funds move is.
- **Daily strip** — the last ~180 trading days coloured by regime.
- **↻ Refresh data** — pulls the latest VIX, daily Fed funds and monthly Fed funds. A failed source is
  named in red. The backend also refreshes by itself on startup (at most hourly).

Edges that were not active in the current regime are drawn faded.

---

## 3. The seven tabs

### Inspector
Click a node to see its type, description, price chart (where data exists) and its upstream and
downstream links.

- **Expand an edge (▼)** to see its label, confidence, notes and the measured statistics
  (r, β, R², n — see [section 4](#4-reading-the-numbers)), plus badges for the data frequency, the
  regime and a validation result (**validated / weak / fails**).
- A purple **"via …"** note means the edge is measured on a stand-in series, not on the node
  itself (see [Stand-ins](#stand-ins-and-proxies)).
- **✎ Edit node / ✎ Edit this edge** — change labels, descriptions, notes, direction, confidence, lag
  and regime tags. Changes are written to the JSON files and are undoable.

### Paths
Pick a source and a target node and find every causal path between them, fastest first. Each path
shows its net direction, average confidence and hop count. Click a path to highlight it.

### Events
A log of historical events. Selecting one highlights the affected nodes and edges and shows price
charts indexed to 100 at the event date. Use the search box, the event-type chips and the
newest/oldest toggle to find events. Events are added through the AI tab.

### AI
Turns a news article into graph updates, using Claude as the parser.

1. Click **Copy context** (copies the graph schema and all existing nodes).
2. In a Claude chat, paste the context, then the article.
3. Paste Claude's JSON reply into the tab.
4. **Review and edit** before anything is saved: the event's type, date, label and description; the
   affected-node chips; each new node's label, type and description; each new edge's label,
   direction, lag, confidence and notes. You can remove any new node or edge (removing a node also
   removes edges that use it). **Reset edits** restores the original proposal.
5. **Commit** writes to `events.json`, `nodes.json` and `edges.json`.

### Sim (counterfactual simulator)
Asks: *if this node moved by X, what happens downstream?*

1. Choose the **source node**.
2. Enter a **shock size** in natural units — basis points for rates and spreads, percent for everything
   else — or click a **σ preset** (0.5σ, 1σ, 2σ, 3σ). The tab shows the node's σ and how many σ your
   shock is; red means 3σ or more.
3. Optionally **+ Add a simultaneous shock** (see below).
4. Pick the **regime for betas**: "all" uses the full history; a regime uses only betas measured in that
   regime (more relevant if you expect that regime, but see the validation notes in section 4).
5. Pick the **Reach** — how many hops the shock may travel (default 2).
6. **▶ Run simulation.**

The source and every affected node are highlighted on the canvas. Results are ranked by absolute impact
and show the move in the node's own unit, a bar, and the lag in days. Click a row for the path taken, the
hop count, and per-shock contributions. Each row has a **reliability tag** (next section).

**Multiple shocks.** Added shocks are propagated separately and summed per node (the model is linear).
If one shock also reaches another shocked node, that node's total includes both, and a note says so.

### Portfolio
Applies a scenario to your holdings.

**Input.** One holding per line: `ticker, USD value[, node]`. Common ETFs and tickers are mapped to
graph nodes automatically (`data/ticker_map.json`); the optional third column forces a node. Bond funds
use a duration, so their P&L is `−duration × yield change`. Holdings that cannot be mapped, or that the
shock cannot reach, are listed, never hidden — "no path" does not mean "safe".

**Forward shock.** Choose a node and size (plus any extra shocks) and run it. You get total P&L, a
per-holding breakdown with the causal path behind each number, and **est. share** — the part of
gross P&L that rests on guessed betas. A high est. share means a weak result.

**What drove the P&L (attribution).**
- *By shock* — splits each holding's P&L by the shock that caused it. This adds up exactly to the total.
- *By link* — the P&L carried through each graph link, to show which relationships your result depends on.
  A multi-hop path counts on every link it uses, so link figures are comparable but **not additive**.
  Click a link to highlight it on the graph, then check it in the Inspector or Validation tab.

**Reverse stress test.** "Which single move would lose X% of the portfolio?" For every node with data it
reports the move required, in the node's unit and in σ, tagged **plausible** (up to 2σ), **severe**
(2–3.5σ) or **extreme** (beyond 3.5σ), plus the loss from a 3σ move. Moves that would need a fall of more
than 100% are counted as unreachable. **use as shock** copies a result into the forward test.

**Historical replay.** Runs your holdings through past stress episodes (the 2008 panic, 2018 Q4, COVID,
the 2022 hiking cycle, the 2022 long-end yield surge, and the 2023 bank stress) and compares *predicted* P&L
(using only betas known before each episode) with *realised* P&L from each holding's mapped node. The
realised figure is a proxy for the node, not the ticker's own history. It also shows the loss "outside the
model" — holdings the graph could not reach — and how often the predicted sign was right.

### Validation
The honesty tab: how well do the measured relationships predict months they were not fitted on? Press
**Re-run backtest** after any data refresh.

- **Summary cards** — counts of validated, weak and fails edges, the median out-of-sample R², how many
  edges have a sign that contradicts the stated direction, validation rate by your confidence score, and
  whether regime-specific betas help.
- **Skill by hop depth** — whether one-hop, two-hop and three-hop paths beat "predicting no move".
- **Edges** — every tested edge with its verdict. Use the **search box**, the verdict chips, the
  **sign ✗** filter (edges whose measured sign is opposite to the stated direction) and the sort menu.
  Click an edge for the full detail.
- **Episodes** — the historical stress windows replayed through the full simulator. Click one to
  highlight every affected node on the graph.
- **What do these numbers mean?** — a collapsible glossary inside the tab.

---

## 4. Reading the numbers

### Edge statistics (Inspector)

| Stat | Meaning |
|------|---------|
| **r** | Correlation between source and target changes (−1 to +1). |
| **β (beta)** | The slope: how much the target moves per unit move in the source. β = 0.6 means a 1% source move has historically come with about a 0.6% target move. For rates and spreads the unit is percentage points, for everything else a percentage change. |
| **R²** | Share of the target's variation the source explains. Low R² (below 0.1) is normal for monthly returns: the link can be real but noisy. |
| **n** | Observations behind the estimate. Small n means a shaky estimate. |
| **freq** | Daily or monthly data. The simulator uses monthly betas only. |
| **regime** | Present when the stats come from one regime rather than the full history. |

### Reliability tags (Simulator and Portfolio)

| Tag | Meaning |
|-----|---------|
| **direct** | One hop, with a measured beta that passed the quality gate. |
| **chain** | Two or more hops, all measured. Indicative only: the backtest shows multi-hop chains have little predictive skill. |
| **est.** | At least one hop used a *guess* — a fallback beta, not a measurement. Treat as a placeholder. |
| **proxy** | At least one hop is measured on a stand-in series (see below). |

**The quality gate.** A measured beta is trusted only if its R² is at least 0.02, it rests on at least 20
months, its slope is statistically distinguishable from zero (|t| ≥ 2), and its sign agrees with the stated
direction. Otherwise the fallback guess is used: 0.10σ of the target per 1σ of the source.

**Damping.** Each extra hop multiplies the effect by 0.8. This is a simple convention, not a fitted value;
testing found no damping setting that gives multi-hop chains real predictive skill.

### Validation numbers

| Term | Meaning |
|------|---------|
| **Out-of-sample (OOS) R²** | Each month is predicted using a beta fitted only on *earlier* months; this is how much better those predictions are than simply guessing the historical average. Negative means worse than that guess. |
| **Hit rate** | How often the predicted direction was right, with a **z-score** against a coin flip. z ≥ 1.645 is better than chance at about the 5% level. |
| **On big source moves** | Hit rate when the source moved by more than usual. |
| **Sign flips** | How often the fitted beta changed sign during the test. Many flips means the relationship is unstable. |
| **Validated** | OOS R² ≥ 0.02 **and** hit-rate z ≥ 1.645 **and** the measured sign matches the stated direction. |
| **Weak** | Some out-of-sample signal and the right sign, but short of the validated bars. |
| **Fails** | OOS R² of zero or below, **or** the sign contradicts the stated direction. |
| **Sign contradicts** | The measured relationship points the opposite way to the direction the author drew. Either the edge was drawn wrongly, the data is a stand-in, or the relationship is unstable — run `python -m graph.sign_review` to see which. |
| **Regime layer** | Whether betas matched to the current regime beat all-history betas out of sample. So far they do not, which is why "all" is the default. |
| **Skill (hop depth)** | `1 − (model error ÷ error of predicting no move)`. Above 0 beats doing nothing. **Typical skill** is the median across paths, **Beat zero** the share of paths above 0. |
| **Confidence score check** | The share of edges validated at each confidence level the author assigned (1–3). Higher confidence should validate more often. |

In the author's own run, one-hop links beat predicting nothing on most paths, while two- and three-hop
chains showed essentially no skill. That is why chained results are labelled indicative. Your own numbers
will differ with your data; check the Validation tab.

### Portfolio numbers

| Term | Meaning |
|------|---------|
| **est. share** | Share of gross P&L that rests on guessed betas. |
| **σ (sigma)** | A node's typical monthly move (standard deviation). A "2σ" shock is a large but plausible month. |
| **plausible / severe / extreme** | A reverse-stress move of up to 2σ / 2–3.5σ / beyond 3.5σ. |
| **Carried through a link** | The P&L that flows over a graph link; not additive across links. |

### Stand-ins and proxies
Some nodes have no price series of their own, or one that cannot be regressed on. INCIDENCE then measures
them on a stand-in and **flags every edge it touches** ("via …", "target ≈ …", the **proxy** tag):

| Node | Measured on | Why |
|------|-------------|-----|
| Fed funds rate (as a source) | 2-year Treasury yield, scaled by the measured pass-through from the policy rate | The policy rate is flat most months, so it cannot be regressed on |
| Fed dot plot, 2026 hike cycle, 2027 cut removal | 2-year Treasury yield | A higher rate projection means higher front-end yields |
| Yen carry trade | USD/JPY | Carry on means a weaker yen |
| HBM memory market | Equal-weight index of Micron, SK Hynix and Samsung | Memory stocks stand in for the market |
| Credit spreads (`hy_spreads`) | FRED `BAA10Y` (Moody's Baa yield minus the 10-year Treasury) | A free, long-history spread series; it is investment-grade-ish and moves less than high-yield spreads |
| LNG market | TTF gas futures | Dutch gas stands in for global LNG |
| Middle East geopolitical risk | Global Geopolitical Risk index | A global measure standing in for a regional one |

A validated result on a stand-in edge validates the stand-in link, not the concept. Edges built on
credit spreads should also be read with care: the Baa spread is *defined* as Baa yield minus the Treasury
yield, so edges from Treasury yields into it partly hold by construction.

### Regimes

| Regime | Condition |
|--------|-----------|
| **Risk-off** | VIX above 28 (takes priority) |
| **ZIRP** | Fed funds below 0.5% |
| **Hiking** | Fed funds up more than 0.25 percentage points over 3 months |
| **Easing** | Fed funds down more than 0.25 percentage points over 3 months |
| **Normal** | everything else |

An edge is tagged with a regime when its fit in that regime is at least 25% better than over the full
history and rests on at least 20 observations. Tags decide which edges are faded on the canvas; the simulator's regime
choice separately selects regime-specific betas. You can override tags in the edge editor.

---

## 5. Worked examples

### "What if the Fed hikes 50 bps?"
1. **Sim** → source `fed_rate`, shock `50` bps, Reach 2, regime "all", **Run**.
2. Read the top rows. The 2-year yield moves most (the Fed rate edges are measured on it, hence the **proxy**
   tag). Look at the tags: **direct** rows are measured; **chain** rows are indicative; **est.** rows are guesses.
3. Click a row to see the path and the lag.
4. Open **Validation**, search the edge (for example `fed_rate yield`) and check its verdict before leaning on it.

### "How exposed is my portfolio to an oil spike?"
1. **Portfolio** → enter holdings, for example `SPY, 50000` and `XLE, 20000`.
2. Choose node `wti`, shock `+20` %, and run. Note the **est. share**.
3. In **What drove the P&L**, find the links carrying the most P&L. Click one: it highlights on the graph.
   Check each in the Inspector. If it is guessed or "fails" in Validation, that part of the result is fragile.
4. Run the **reverse stress test** with, say, a 10% loss to see which single node would have to move, and by how
   many σ.

### "Is this link real?"
1. **Validation** → **Edges** → search for the two nodes.
2. Look at the verdict, OOS R², hit rate and z-score, and the sign-flip count.
3. If it says "sign contradicts", read the label and run `python -m graph.sign_review`. If the edge was drawn
   wrongly, fix its direction in the Inspector, then re-run enrichment and the backtest.

---

## 6. Keeping the data current

| Task | Command (from `backend/`, venv active) |
|------|----------------------------------------|
| Reload everything | `python -m data.ingest` |
| Reload only some nodes | `python -m data.ingest hy_spreads ecb` |
| Load the GPR file | `python -m data.gpr` |
| Recompute edge statistics | `python -m graph.enrichment` |
| Re-tag regimes | `python -m graph.regime_tagger` |
| Re-run the backtest | `python -m graph.backtest` (or the button in the Validation tab) |
| Coverage report | `python -m graph.coverage` |
| Review sign contradictions | `python -m graph.sign_review` |
| Validate the JSON data | `python validate_data.py` |

**After changing data or code:** ingest → enrichment → backtest → restart the backend. Restart the backend
whenever backend code or the enrichment output changes.

**Coverage.** `python -m graph.coverage` shows how many edges have measured betas and which nodes block the
rest. Most blockers are abstract nodes (actors, policy states) with no price series; adding data cannot fix
those.

**Editing the graph by hand.** `nodes.json`, `edges.json` and `events.json` in `backend/data/` are the source
of truth. Edits in the Inspector and AI tab write to them. Back them up or keep them in git.

### Data sources

| Series | Source |
|--------|--------|
| Equity indices, sector ETFs, commodities, FX, crypto, the VIX, Treasury yields | Yahoo Finance |
| Fed funds, CPI, PCE, payrolls, unemployment, GDP, 2-year yield (`DGS2`), credit spread (`BAA10Y`), ECB rate, and others | FRED |
| Geopolitical risk | Caldara–Iacoviello GPR index (manual download) |

The exact node-to-series mapping is in `backend/data/ingest.py`.

---

## 7. Limits and good practice

- **The map is a set of hypotheses.** Directions and lags are the author's judgement; the data tests them.
  Many edges stay on guesses because one end has no data.
- **Monthly, linear, average relationships.** The betas describe typical monthly co-movement, not
  intraday behaviour, jumps or non-linear effects. There is no volatility, gamma or option payoff in the
  model.
- **Association is not causation.** The validation checks sign and predictive skill, not mechanism.
- **Longer chains are weaker.** Prefer one-hop results and keep Reach at 2 unless you are exploring.
- **Check `est. share` and the tags** before trusting a portfolio number. A result built on guesses is a
  prompt for thought, not a figure to report.
- **US-centred.** Coverage of other markets is thin.
- **Not financial advice.** This is an analytical and educational tool.

---

## 8. Troubleshooting

| Symptom | Fix |
|---------|-----|
| `ModuleNotFoundError: duckdb` (or any module) | The virtual environment is not active: `source venv/bin/activate` |
| `No module named 'xlrd'` when loading GPR | `pip install xlrd openpyxl` |
| Edge shows no statistics | Run `python -m graph.enrichment`; edges with no data on one end have none |
| Validation tab is empty | Run `python -m graph.backtest` or press **Re-run backtest** |
| "edge_stats has an outdated layout" message | Expected once after an upgrade: re-run enrichment |
| A series failed to load during ingest | Check the printed `ERR` line (often a missing FRED key or an unavailable series); the rest still loads |
| Regime monitor shows stale data | Press **↻ Refresh data**; it needs a FRED key for Fed funds and network access for the VIX |
| Changes do not show up | Restart the backend; the frontend reloads on save |
