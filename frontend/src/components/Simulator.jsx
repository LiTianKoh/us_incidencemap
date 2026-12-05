import { useState, useEffect } from "react"
import { api } from "../api/client"

const REGIMES = ["all", "zirp", "hiking", "easing", "risk_off", "normal"]

const REGIME_COLOURS = {
  all:      "bg-slate-700 text-slate-300",
  zirp:     "bg-blue-900 text-blue-300",
  hiking:   "bg-red-900 text-red-300",
  easing:   "bg-emerald-900 text-emerald-300",
  risk_off: "bg-orange-900 text-orange-300",
  normal:   "bg-slate-700 text-slate-300",
}

const CONFIDENCE_LABEL = { 1: "low", 2: "mod", 3: "high" }

// Quick-fill σ presets — clicking these back-calculates to real units
const SIGMA_PRESETS = [0.5, 1, 2, 3]

export default function Simulator({ nodes, edges, onSimResult, currentRegime }) {
  const [sourceId,   setSourceId]   = useState("")
  const [shockReal,  setShockReal]  = useState("")   // raw input in natural units
  const [regime,     setRegime]     = useState(currentRegime ?? "all")
  const [maxHops,    setMaxHops]    = useState(2)    // backtest: only 1-hop paths have real skill
  const [extra,      setExtra]      = useState([])   // extra simultaneous shocks [{node, value}]
  const [running,    setRunning]    = useState(false)
  const [results,    setResults]    = useState(null)
  const [error,      setError]      = useState(null)
  const [expanded,   setExpanded]   = useState(null)
  const [sigmas,     setSigmas]     = useState({})   // {node_id: {sigma, unit, examples}}
  const [loadingSig, setLoadingSig] = useState(false)

  // Load σ data once on mount
  useEffect(() => {
    setLoadingSig(true)
    api.nodeSigmas()
      .then(setSigmas)
      .catch(() => {})
      .finally(() => setLoadingSig(false))
  }, [])

  const sortedNodes = [...nodes].sort((a, b) => (a.label ?? a.id).localeCompare(b.label ?? b.id))

  // Derived values for the selected node
  const nodeData  = sigmas[sourceId]
  const unit      = nodeData?.unit ?? "%"
  const sigmaVal  = nodeData?.sigma ?? null
  const examples  = nodeData?.examples ?? []
  const shockNum  = parseFloat(shockReal)
  const shockInSd = (sigmaVal && !isNaN(shockNum))
    ? (shockNum / sigmaVal)
    : null

  function applyPreset(sd) {
    if (sigmaVal) {
      setShockReal(String(parseFloat((sd * sigmaVal).toFixed(4))))
    }
  }

  async function runSimulation() {
    if (!sourceId || !shockReal || isNaN(shockNum)) return
    setRunning(true)
    setError(null)
    setResults(null)
    setExpanded(null)

    try {
      const extras = extra.filter(x => x.node && x.value !== "" && !isNaN(parseFloat(x.value)))
      if (extras.some(x => x.node === sourceId) || new Set(extras.map(x => x.node)).size !== extras.length)
        throw new Error("Each node can only be shocked once — combine duplicates into one shock.")
      const data = extras.length
        ? await api.simulateScenario(
            [{ node_id: sourceId, shock_real: shockNum },
             ...extras.map(x => ({ node_id: x.node, shock_real: parseFloat(x.value) }))],
            regime, maxHops)
        : await api.simulate(sourceId, shockNum, null, regime, maxHops)
      if (data.detail) throw new Error(data.detail)
      setResults(data)

      // Auto-highlight: source + all affected nodes + connecting edges
      const affectedIds = new Set(data.results.map(r => r.node_id))
      if (data.shocks) data.shocks.forEach(x => affectedIds.add(x.node_id))
      const affectedEdges = (edges ?? []).filter(e =>
        (affectedIds.has(e.source) || e.source === sourceId) &&
        (affectedIds.has(e.target) || e.target === sourceId) &&
        (affectedIds.has(e.source) || affectedIds.has(e.target))
      )
      onSimResult?.({
        sourceNode:    sourceId,
        path:          [...affectedIds],
        edges:         affectedEdges,
        net_direction: 0,
        total_lag_days: 0,
        isSimulation:  true,
      })
    } catch (e) {
      setError(e.message)
    } finally {
      setRunning(false)
    }
  }

  const maxImpact = results
    ? Math.max(...results.results.map(r => Math.abs(r.impact_pct)), 0.001)
    : 1

  return (
    <div className="pb-4 space-y-4 text-sm">

      {/* Header */}
      <div className="px-4 pt-4">
        <h2 className="text-white font-semibold text-base">Counterfactual Simulator</h2>
        <p className="text-slate-500 text-xs mt-0.5">
          Shock a node and trace downstream impact via empirical betas
        </p>
      </div>

      <div className="px-4 space-y-3">

        {/* Source node */}
        <div>
          <label className="text-slate-400 text-xs block mb-1">Source node</label>
          <select
            value={sourceId}
            onChange={e => { setSourceId(e.target.value); setShockReal("") }}
            className="w-full bg-slate-700 text-white rounded px-2 py-1.5 text-xs
                       border border-slate-600 focus:border-blue-500 focus:outline-none"
          >
            <option value="">— select a node —</option>
            {sortedNodes.map(n => (
              <option key={n.id} value={n.id}>{n.label}</option>
            ))}
          </select>
        </div>

        {/* Shock input */}
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="text-slate-400 text-xs">
              Shock size
              {sourceId && (
                <span className="ml-1 text-slate-500">
                  ({loadingSig ? "loading…" : sigmaVal
                    ? `1σ = ${sigmaVal.toFixed(2)}${unit}`
                    : "no σ data"})
                </span>
              )}
            </label>
            {shockInSd !== null && (
              <span className={`text-xs font-mono font-medium ${
                Math.abs(shockInSd) >= 3 ? "text-red-400" :
                Math.abs(shockInSd) >= 2 ? "text-orange-400" :
                Math.abs(shockInSd) >= 1 ? "text-amber-400" :
                "text-slate-400"
              }`}>
                = {shockInSd > 0 ? "+" : ""}{shockInSd.toFixed(2)}σ
              </span>
            )}
          </div>

          {/* Numeric input */}
          <div className="flex gap-2 items-center">
            <input
              type="number"
              value={shockReal}
              onChange={e => setShockReal(e.target.value)}
              placeholder={unit === "bps" ? "e.g. 25" : "e.g. 1.0"}
              className="flex-1 bg-slate-700 text-white rounded px-2 py-1.5 text-xs
                         border border-slate-600 focus:border-blue-500 focus:outline-none"
            />
            <span className="text-slate-400 text-xs font-mono w-6 flex-shrink-0">
              {unit}
            </span>
          </div>

          {/* σ quick-fill presets */}
          {sigmaVal && (
            <div className="flex gap-1.5 mt-1.5">
              {SIGMA_PRESETS.map(sd => (
                <button key={sd} onClick={() => applyPreset(sd)}
                  className="flex-1 py-0.5 rounded text-xs border transition-colors
                             bg-slate-800 border-slate-600 text-slate-500
                             hover:border-slate-400 hover:text-slate-300">
                  {sd}σ
                </button>
              ))}
            </div>
          )}

          {/* Reference examples */}
          {examples.length > 0 && (
            <div className="mt-2 space-y-0.5">
              {examples.map(ex => (
                <button key={ex.value}
                  onClick={() => setShockReal(String(ex.value))}
                  className="w-full flex items-center justify-between
                             text-xs text-slate-500 hover:text-slate-300
                             hover:bg-slate-700 rounded px-2 py-0.5 transition-colors text-left">
                  <span>{ex.label}</span>
                  <span className="font-mono text-slate-600">
                    {ex.value}{unit}
                    {sigmaVal && (
                      <span className="ml-1">
                        = {(ex.value / sigmaVal).toFixed(1)}σ
                      </span>
                    )}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Extra simultaneous shocks */}
        <div>
          {extra.map((x, i) => {
            const u = sigmas[x.node]?.unit ?? "%"
            return (
              <div key={i} className="flex items-center gap-1.5 mb-1.5">
                <select value={x.node}
                  onChange={e => setExtra(ex => ex.map((y, j) => j === i ? { ...y, node: e.target.value } : y))}
                  className="flex-1 min-w-0 bg-slate-800 border border-slate-600 text-slate-200 text-xs rounded px-2 py-1">
                  <option value="">— node —</option>
                  {sortedNodes.map(n => <option key={n.id} value={n.id}>{n.label}</option>)}
                </select>
                <input type="number" value={x.value} placeholder={u}
                  onChange={e => setExtra(ex => ex.map((y, j) => j === i ? { ...y, value: e.target.value } : y))}
                  className="w-20 bg-slate-800 border border-slate-600 text-slate-200 text-xs rounded px-2 py-1" />
                <span className="text-slate-500 text-xs w-6">{u}</span>
                <button onClick={() => setExtra(ex => ex.filter((_, j) => j !== i))}
                  className="text-slate-500 hover:text-red-400 text-xs" title="Remove shock">✕</button>
              </div>
            )
          })}
          <button onClick={() => setExtra(ex => [...ex, { node: "", value: "" }])}
            className="text-blue-400 hover:text-blue-300 text-xs">
            + Add a simultaneous shock
          </button>
          {extra.length > 0 && (
            <p className="text-slate-600 text-xs mt-1">
              Effects are added together. Each shock is an extra move on top of what the others cause.
            </p>
          )}
        </div>

        {/* Regime */}
        <div>
          <label className="text-slate-400 text-xs block mb-1">Regime for betas</label>
          <div className="flex flex-wrap gap-1.5">
            {REGIMES.map(r => (
              <button key={r} onClick={() => setRegime(r)}
                className={`px-2 py-0.5 rounded text-xs font-medium border transition-colors ${
                  regime === r
                    ? "border-blue-500 " + REGIME_COLOURS[r]
                    : "bg-slate-800 border-slate-600 text-slate-500 hover:border-slate-400"
                }`}>
                {r}
              </button>
            ))}
          </div>
        </div>

        {/* Reach */}
        <div>
          <label className="text-slate-400 text-xs block mb-1">Reach</label>
          <div className="flex gap-1.5">
            {[[1, "Direct only"], [2, "Up to 2 hops"], [10, "Full chain"]].map(([v, l]) => (
              <button key={v} onClick={() => setMaxHops(v)}
                title={v === 10 ? "Backtest shows chains of 3+ hops have no out-of-sample skill — indicative only" : undefined}
                className={`px-2 py-0.5 rounded text-xs font-medium border transition-colors ${
                  maxHops === v
                    ? "border-blue-500 bg-slate-600 text-white"
                    : "bg-slate-800 border-slate-600 text-slate-500 hover:border-slate-400"
                }`}>
                {l}
              </button>
            ))}
          </div>
          <p className="text-slate-600 text-xs mt-1">
            Direct effects are backtest-validated; longer chains are not.
          </p>
        </div>

        {/* Run button */}
        <button
          onClick={runSimulation}
          disabled={!sourceId || !shockReal || isNaN(shockNum) || running}
          className="w-full bg-blue-600 hover:bg-blue-500 disabled:bg-slate-700
                     disabled:text-slate-500 text-white rounded px-3 py-2 text-xs
                     font-medium transition-colors">
          {running ? "Simulating…" : "▶ Run simulation"}
        </button>
      </div>

      {/* Error */}
      {error && (
        <div className="mx-4 bg-red-900/40 border border-red-700 rounded px-3 py-2">
          <p className="text-red-400 text-xs">{error}</p>
        </div>
      )}

      {/* Results */}
      {results && (
        <div className="px-4 space-y-2">

          {/* Summary */}
          <div className="space-y-0.5">
            <p className="text-slate-400 text-xs">
              <span className="text-white font-medium">{results.affected}</span> nodes affected
              {" · "}
              <span className={`px-1.5 py-0.5 rounded text-xs ${REGIME_COLOURS[results.regime]}`}>
                {results.regime}
              </span>
            </p>
            <p className="text-slate-500 text-xs font-mono">
              {results.shocks
                ? results.shocks.map(x => `${x.node_id} ${x.shock_real > 0 ? "+" : ""}${x.shock_real}${x.unit}`).join("  ·  ")
                : results.shock_real !== null
                ? `${results.shock_real > 0 ? "+" : ""}${results.shock_real}${results.unit} = ${results.shock_std > 0 ? "+" : ""}${results.shock_std}σ`
                : `${results.shock_std > 0 ? "+" : ""}${results.shock_std}σ`
              }
            </p>
            <p className="text-slate-600 text-xs">
              Click canvas to clear highlights.
            </p>
          </div>

          {results.linked_shocks?.length > 0 && (
            <p className="text-amber-500 text-xs">
              Linked shocks: {results.linked_shocks.map(l => `${l.from} → ${l.to}`).join(", ")}. One shock also
              moves another shocked node through the graph, so that node's total includes both.
            </p>
          )}

          {/* Impact list */}
          <div className="space-y-1">
            {results.results.map((r, i) => (
              <div key={r.node_id} className="bg-slate-700 rounded overflow-hidden">
                <div
                  className="relative px-3 py-1.5 cursor-pointer hover:bg-slate-600 transition-colors"
                  onClick={() => setExpanded(expanded === i ? null : i)}
                >
                  <div
                    className={`absolute left-0 top-0 h-full opacity-20 rounded ${
                      r.impact > 0 ? "bg-emerald-500" : "bg-red-500"
                    }`}
                    style={{ width: `${(Math.abs(r.impact_pct) / maxImpact) * 100}%` }}
                  />
                  <div className="relative flex items-center justify-between gap-2">
                    <span className="text-slate-200 text-xs truncate flex-1">{r.label}</span>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      <span className={`text-xs font-mono font-medium ${
                        r.impact > 0 ? "text-emerald-400" : "text-red-400"
                      }`}>
                        {r.impact > 0 ? "+" : ""}{r.impact_pct.toFixed(2)}{r.unit === "bps" ? " bps" : "%"}
                      </span>
                      {r.empirical === false && (
                        <span
                          className="text-amber-500 text-xs"
                          title={`${r.fallback_hops} edge(s) on this path have no usable empirical beta — a default guess was used`}
                        >
                          est.
                        </span>
                      )}
                      {r.proxy_hops > 0 && (
                        <span
                          className="text-violet-400 text-xs"
                          title="At least one link on this path is measured on a stand-in series, not the node itself (for example Fed funds edges use the 2-year yield, the dot plot is measured as the 2-year yield, HBM as the memory-stock average). Treat as an approximation; see the Validation tab for which stand-in."
                        >
                          proxy
                        </span>
                      )}
                      {r.reliability === "chained" && (
                        <span
                          className="text-sky-400 text-xs"
                          title="Chained through 2+ measured edges. Walk-forward tests show multi-hop chains have no demonstrated out-of-sample skill — treat as indicative direction only."
                        >
                          chain
                        </span>
                      )}
                      <span className="text-slate-500 text-xs">{r.lag_days}d</span>
                      <span className="text-slate-600 text-xs">{expanded === i ? "▲" : "▼"}</span>
                    </div>
                  </div>
                </div>

                {expanded === i && (
                  <div className="border-t border-slate-600 px-3 py-2 space-y-1.5">
                    <div className="flex gap-3 text-xs">
                      <span className="text-slate-500">
                        Hops: <span className="text-slate-300">{r.n_hops}</span>
                      </span>
                      <span className="text-slate-500">
                        Confidence: <span className="text-slate-300">
                          {CONFIDENCE_LABEL[Math.round(r.confidence)] ?? r.confidence}
                        </span>
                      </span>
                      <span className="text-slate-500">
                        Via: <span className="text-slate-300">{r.via}</span>
                      </span>
                    </div>
                    <p className="text-slate-500 text-xs font-mono">
                      {r.path.join(" → ")}
                    </p>
                    {r.contributions?.length > 1 && (
                      <div className="text-xs text-slate-400 space-y-0.5">
                        <p className="text-slate-500">Contributions:</p>
                        {r.contributions.map((c, k) => (
                          <p key={k} className="font-mono">
                            {c.source}: {c.impact_pct > 0 ? "+" : ""}{c.impact_pct}{r.unit === "bps" ? " bps" : "%"}
                            {c.n_hops > 0 && <span className="text-slate-600"> ({c.n_hops} hop{c.n_hops > 1 ? "s" : ""})</span>}
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>

          {results.affected === 0 && (
            <p className="text-slate-500 text-xs text-center py-4">
              No downstream nodes reached — check if this node has outgoing edges
              with empirical data.
            </p>
          )}
        </div>
      )}

      {!results && !running && !error && (
        <p className="text-slate-600 text-xs text-center px-4 py-6">
          Select a node and enter a shock size to simulate downstream impact.
        </p>
      )}
    </div>
  )
}
