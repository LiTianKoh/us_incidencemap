import { useEffect, useRef, useState } from "react"
import { api } from "../api/client"

// Strip colours for the daily history (one cell per trading day)
const STRIP = {
  zirp: "#3b82f6", hiking: "#ef4444", easing: "#10b981", risk_off: "#f97316", normal: "#475569",
}

const pp = (x) => `${x > 0 ? "+" : ""}${x.toFixed(2)} pp`

/**
 * Regime badge (top-left of the graph). Click it for the monitor: the official month-end
 * regime next to a daily provisional nowcast, how fresh each input is, how close each
 * trigger is, and a button that pulls the latest data.
 */
export default function RegimeMonitor({ currentRegime, colours, onRefreshed }) {
  const [open, setOpen]       = useState(false)
  const [mon, setMon]         = useState(null)
  const [busy, setBusy]       = useState(false)
  const [error, setError]     = useState(null)
  const boxRef = useRef(null)

  async function load() {
    try {
      const m = await api.regimeMonitor()
      if (m.detail) throw new Error(m.detail)
      setMon(m); setError(null)
    } catch (e) { setError(e.message) }
  }

  // Load once for the badge's warning dot; reload each time the panel opens
  useEffect(() => { load() }, [])
  useEffect(() => { if (open) load() }, [open])

  // Click outside closes the panel
  useEffect(() => {
    if (!open) return
    const onDown = (e) => { if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false) }
    document.addEventListener("mousedown", onDown)
    return () => document.removeEventListener("mousedown", onDown)
  }, [open])

  async function refresh() {
    setBusy(true); setError(null)
    try {
      const m = await api.regimeRefresh()
      if (m.detail) throw new Error(m.detail)
      setMon(m)
      onRefreshed?.()      // the official regime may have moved too
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }

  const official = colours[currentRegime?.regime] ?? colours.normal
  const nc = mon?.available ? mon.nowcast : null
  const ncStyle = nc ? (colours[nc.regime] ?? colours.normal) : null
  const flagged = mon?.available && (mon.stale?.length > 0 || mon.diverges)
  const r = mon?.refresh_result ?? mon?.refresh
  const failed = r && r.sources ? Object.entries(r.sources).filter(([, v]) => !v.ok) : []

  return (
    <div ref={boxRef} className="absolute top-4 left-4 z-10">
      <button onClick={() => setOpen(o => !o)}
              title="Open the regime monitor"
              className={`flex items-center gap-2 ${official.bg} ${official.text}
                          rounded-lg px-3 py-1.5 text-xs font-medium
                          border border-white/10 shadow-lg hover:border-white/30 transition-colors`}>
        <span className="w-2 h-2 rounded-full bg-current opacity-80" />
        <span>{official.label} regime</span>
        {currentRegime?.since && <span className="opacity-50 font-normal">since {currentRegime.since}</span>}
        {flagged && <span className="text-amber-400" title="Stale data, or the daily nowcast differs">●</span>}
        <span className="opacity-50">{open ? "▲" : "▼"}</span>
      </button>

      {open && (
        <div className="mt-2 w-80 bg-slate-800 border border-slate-600 rounded-lg shadow-xl p-3 space-y-3 text-xs text-slate-300">
          <p className="text-white font-medium text-sm">Regime monitor</p>

          {error && <p className="text-red-400">{error}</p>}
          {!mon && !error && <p className="text-slate-500">Loading…</p>}
          {mon && !mon.available && <p className="text-amber-400">{mon.reason}</p>}

          {nc && (
            <>
              {/* Official vs nowcast */}
              <div className="space-y-1.5">
                <div className="flex justify-between items-center">
                  <span className="text-slate-500">Month-end <span className="text-slate-600">(used for betas)</span></span>
                  <span className={`px-2 py-0.5 rounded ${official.bg} ${official.text}`}>{official.label}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-slate-500">Nowcast <span className="text-slate-600">(daily, provisional)</span></span>
                  <span className={`px-2 py-0.5 rounded ${ncStyle.bg} ${ncStyle.text}`}>{ncStyle.label}</span>
                </div>
                <p className="text-slate-500">
                  Nowcast has read {ncStyle.label} for {nc.days_in_regime} trading day{nc.days_in_regime > 1 ? "s" : ""}
                  {" "}(since {nc.since}).
                </p>
                {mon.diverges && (
                  <p className="text-amber-400">
                    The daily read differs from the month-end regime. Month-end only catches up when the
                    month closes (and FEDFUNDS is published), so treat the nowcast as an early warning.
                  </p>
                )}
              </div>

              {/* Inputs and freshness */}
              <div className="space-y-1">
                <p className="text-slate-500">Inputs</p>
                <div className="flex justify-between">
                  <span>VIX</span>
                  <span className="font-mono text-slate-100">
                    {nc.vix.toFixed(1)}
                    <span className="text-slate-500"> · as of {mon.as_of.vix}</span>
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Fed funds</span>
                  <span className="font-mono text-slate-100">
                    {nc.fed.toFixed(2)}%
                    <span className="text-slate-500"> · {pp(nc.fed_delta_3m)} / 3m</span>
                  </span>
                </div>
                <p className="text-slate-600">{nc.fed_source}{mon.as_of.dff ? ` · as of ${mon.as_of.dff}` : ""}</p>
                {mon.stale.map((s) => (
                  <p key={s.input} className="text-amber-400">
                    {s.note
                      ? `${s.input}: ${s.note}.`
                      : `${s.input} data is ${s.age_days} days old (as of ${s.as_of}). Refresh to update.`}
                  </p>
                ))}
              </div>

              {/* Distance to triggers */}
              <div className="space-y-1">
                <p className="text-slate-500">How close are the triggers?</p>
                <p>
                  Risk-off: VIX {nc.vix.toFixed(1)} vs trigger {mon.thresholds.vix_trigger}
                  {nc.regime === "risk_off"
                    ? <span className="text-slate-500"> (clears below {mon.thresholds.vix_exit})</span>
                    : <span className="text-slate-500"> ({(mon.thresholds.vix_trigger - nc.vix).toFixed(1)} away)</span>}
                </p>
                <p>
                  Hiking / easing: 3-month change {pp(nc.fed_delta_3m)}
                  <span className="text-slate-500"> (±{mon.thresholds.hike_delta.toFixed(2)} triggers)</span>
                </p>
                {mon.watch.map((w, i) => <p key={i} className="text-amber-400">{w}</p>)}
              </div>

              {/* Daily history strip */}
              <div>
                <p className="text-slate-500 mb-1">Daily nowcast, last {mon.history.length} trading days</p>
                <div className="flex gap-px h-4">
                  {mon.history.map((h) => (
                    <div key={h.date} className="flex-1 min-w-0"
                         style={{ background: STRIP[h.regime] ?? STRIP.normal }}
                         title={`${h.date}: ${h.regime.replace("_", "-")} (VIX ${h.vix})`} />
                  ))}
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-0.5 mt-1 text-slate-500">
                  {Object.entries(STRIP).map(([k, c]) => (
                    <span key={k} className="flex items-center gap-1">
                      <span className="w-2 h-2 inline-block" style={{ background: c }} />{k.replace("_", "-")}
                    </span>
                  ))}
                </div>
              </div>
            </>
          )}

          {/* Refresh */}
          <div className="border-t border-slate-700 pt-2 space-y-1">
            <button onClick={refresh} disabled={busy}
                    className="w-full bg-blue-600 hover:bg-blue-500 disabled:bg-slate-600 text-white rounded px-3 py-1.5 font-medium">
              {busy ? "Refreshing…" : "↻ Refresh data"}
            </button>
            {r?.at && (
              <p className="text-slate-600">
                Last attempt {new Date(r.at).toLocaleString()}
                {r.ok === true && " — all sources OK"}
              </p>
            )}
            {failed.map(([name, v]) => (
              <p key={name} className="text-red-400">{name}: {v.error}</p>
            ))}
            <p className="text-slate-600">
              Pulls the latest VIX, daily fed funds and monthly FEDFUNDS only. Run
              {" "}<span className="font-mono">python -m data.ingest</span> for a full reload.
            </p>
          </div>
        </div>
      )}
    </div>
  )
}
