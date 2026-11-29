import { useState, useEffect } from "react"
import { api } from "../api/client"

const TYPE_COLOURS = {
  macro_shock:      "bg-red-500",
  monetary_policy:  "bg-blue-500",
  financial_shock:  "bg-orange-500",
  geopolitical:     "bg-purple-500",
  trade_policy:     "bg-amber-500",
  fiscal_policy:    "bg-teal-500",
}

const NODE_TYPES = ["actor", "market", "indicator", "sector"]
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

// Click ✎ to edit a value in place; Enter / ✓ saves, Esc / ✕ cancels.
function EditText({ value, onSave, multiline = false, placeholder = "—", validate, className = "" }) {
  const [editing, setEditing] = useState(false)
  const [draft,   setDraft]   = useState("")
  const [err,     setErr]     = useState(null)

  function start() { setDraft(value ?? ""); setErr(null); setEditing(true) }
  function save() {
    const msg = validate?.(draft)
    if (msg) { setErr(msg); return }
    onSave(draft.trim()); setEditing(false)
  }

  if (!editing) {
    return (
      <span className={`group ${className}`}>
        {value ? value : <span className="text-slate-600 italic">{placeholder}</span>}
        <button onClick={start} title="Edit"
                className="ml-1.5 text-slate-500 hover:text-blue-400 opacity-60 hover:opacity-100">✎</button>
      </span>
    )
  }
  const common = {
    value: draft, autoFocus: true,
    onChange: (e) => { setDraft(e.target.value); setErr(null) },
    onKeyDown: (e) => {
      if (e.key === "Escape") setEditing(false)
      if (e.key === "Enter" && (!multiline || e.metaKey || e.ctrlKey)) { e.preventDefault(); save() }
    },
    className: "w-full bg-slate-800 border border-blue-500 text-slate-100 rounded px-2 py-1 text-xs focus:outline-none",
  }
  return (
    <span className="block w-full">
      {multiline ? <textarea rows={4} {...common} /> : <input {...common} />}
      {err && <span className="block text-red-400 text-xs mt-0.5">{err}</span>}
      <span className="flex gap-3 mt-1 text-xs">
        <button onClick={save} className="text-emerald-400 hover:text-emerald-300">✓ Save</button>
        <button onClick={() => setEditing(false)} className="text-slate-400 hover:text-white">✕ Cancel</button>
        {multiline && <span className="text-slate-600">⌘/Ctrl+Enter saves</span>}
      </span>
    </span>
  )
}

function EditSelect({ value, options, onSave }) {
  return (
    <select value={value ?? ""} onChange={(e) => onSave(e.target.value)}
            className="bg-slate-800 border border-slate-600 text-slate-200 text-xs rounded px-1.5 py-0.5">
      {!options.includes(value) && <option value={value ?? ""}>{value || "—"}</option>}
      {options.map(o => <option key={o} value={o}>{o.replace("_", " ")}</option>)}
    </select>
  )
}

export default function AIIngestion({ onCommit }) {
  const [context,    setContext]    = useState("")
  const [jsonInput,  setJsonInput]  = useState("")
  const [proposal,   setProposal]   = useState(null)
  const [original,   setOriginal]   = useState(null)   // as parsed, for "Reset edits"
  const [notice,     setNotice]     = useState(null)
  const [parseError, setParseError] = useState(null)
  const [committing, setCommitting] = useState(false)
  const [committed,  setCommitted]  = useState(false)
  const [error,      setError]      = useState(null)
  const [step,       setStep]       = useState(1) // 1: get context, 2: paste JSON

  useEffect(() => {
    fetch("http://localhost:8000/ai/context")
      .then(r => r.json())
      .then(d => setContext(d.context))
  }, [])

  function handleParseJSON() {
    setParseError(null)
    setProposal(null)
    let raw = jsonInput.trim()
    if (raw.startsWith("```")) {
      raw = raw.split("```")[1]
      if (raw.startsWith("json")) raw = raw.slice(4)
      raw = raw.trim()
    }
    try {
      const parsed = JSON.parse(raw)
      setProposal(parsed)
      setOriginal(JSON.stringify(parsed))
      setNotice(null)
      setParseError(null)
    } catch (e) {
      setParseError(`Invalid JSON: ${e.message}`)
    }
  }

  const edited = proposal && original && JSON.stringify(proposal) !== original

  const setEvent = (k, v) => setProposal(p => ({ ...p, event: { ...p.event, [k]: v } }))
  const setNode  = (i, k, v) => setProposal(p => ({ ...p, new_nodes: p.new_nodes.map((n, j) => j === i ? { ...n, [k]: v } : n) }))
  const setEdge  = (i, k, v) => setProposal(p => ({ ...p, new_edges: p.new_edges.map((e, j) => j === i ? { ...e, [k]: v } : e) }))

  function removeAffected(id) {
    setProposal(p => ({ ...p, event: { ...p.event, affected_nodes: p.event.affected_nodes.filter(x => x !== id) } }))
  }
  function removeEdge(i) {
    setProposal(p => ({ ...p, new_edges: p.new_edges.filter((_, j) => j !== i) }))
  }
  function removeNode(i) {
    // A removed node would leave dangling references, so remove those too and say so.
    const id = proposal.new_nodes[i].id
    const edges = (proposal.new_edges ?? []).filter(e => e.source !== id && e.target !== id)
    const dropped = (proposal.new_edges ?? []).length - edges.length
    const inEvent = proposal.event?.affected_nodes?.includes(id)
    setNotice(`Removed node "${id}"` + (dropped ? ` and ${dropped} edge${dropped > 1 ? "s" : ""} that used it` : "")
              + (inEvent ? " (and from the event's affected nodes)" : "") + ".")
    setProposal({
      ...proposal,
      new_nodes: proposal.new_nodes.filter((_, j) => j !== i),
      new_edges: edges,
      event: { ...proposal.event, affected_nodes: (proposal.event?.affected_nodes ?? []).filter(x => x !== id) },
    })
  }

  async function handleCommit() {
    if (!proposal) return
    if (proposal.event?.date && !DATE_RE.test(proposal.event.date)) {
      setError("Event date must look like 2026-03-14."); return
    }
    setCommitting(true)
    setError(null)
    try {
      const result = await api.commitEvent(proposal)
      if (result.detail) throw new Error(result.detail)
      setCommitted(true)
      onCommit?.()
    } catch (e) {
      setError(e.message)
    } finally {
      setCommitting(false)
    }
  }

  return (
    <div className="p-4 space-y-4 text-sm">
      <div>
        <h2 className="text-white font-semibold text-base mb-1">AI Event Ingestion</h2>
        <p className="text-slate-400 text-xs leading-relaxed">
          Use Claude to analyse news and propose graph updates.
          No API key needed — paste the context into a Claude chat.
        </p>
      </div>

      {/* Step tabs */}
      <div className="flex border-b border-slate-600">
        {[
          { n: 1, label: "1. Get context" },
          { n: 2, label: "2. Paste result" },
        ].map(s => (
          <button
            key={s.n}
            onClick={() => setStep(s.n)}
            className={`flex-1 py-2 text-xs font-medium transition-colors
              ${step === s.n
                ? "text-white border-b-2 border-blue-500"
                : "text-slate-400 hover:text-slate-200"}`}
          >
            {s.label}
          </button>
        ))}
      </div>

      {/* Step 1 — copy context */}
      {step === 1 && (
        <div className="space-y-3">
          <p className="text-slate-400 text-xs leading-relaxed">
            Copy the context below, open a new Claude chat, paste it, then add your news article at the end.
          </p>

          {context ? (
            <>
              <div className="bg-slate-700 rounded p-3 text-xs text-slate-300 font-mono
                              max-h-48 overflow-y-auto whitespace-pre-wrap border border-slate-600">
                {context}
              </div>
              <button
                onClick={() => navigator.clipboard.writeText(
                  context + "\n\nNews article to analyse:\n"
                )}
                className="w-full bg-slate-600 hover:bg-slate-500 text-white rounded
                           px-3 py-2 font-medium transition-colors text-xs"
              >
                Copy context to clipboard
              </button>
              <div className="bg-slate-700 rounded p-3 text-xs text-slate-400 space-y-1">
                <p className="text-slate-300 font-medium">Then in Claude chat:</p>
                <p>1. Paste the copied context</p>
                <p>2. Add your news article below it</p>
                <p>3. Claude returns a JSON proposal</p>
                <p>4. Come back here → Step 2 → paste the JSON</p>
              </div>
              <button
                onClick={() => setStep(2)}
                className="w-full bg-blue-600 hover:bg-blue-500 text-white rounded
                           px-3 py-2 font-medium transition-colors text-xs"
              >
                Got the JSON → Go to Step 2
              </button>
            </>
          ) : (
            <p className="text-slate-500 text-xs">Loading context…</p>
          )}
        </div>
      )}

      {/* Step 2 — paste JSON */}
      {step === 2 && (
        <div className="space-y-3">
          <p className="text-slate-400 text-xs">
            Paste Claude's JSON response below.
          </p>
          <textarea
            value={jsonInput}
            onChange={(e) => { setJsonInput(e.target.value); setProposal(null); setParseError(null) }}
            placeholder='Paste JSON here… { "event": { ... } }'
            rows={8}
            className="w-full bg-slate-700 text-slate-200 rounded px-3 py-2 text-xs
                       placeholder-slate-500 resize-none border border-slate-600
                       focus:outline-none focus:border-blue-500 font-mono"
          />
          {parseError && (
            <p className="text-red-400 text-xs">{parseError}</p>
          )}
          <button
            onClick={handleParseJSON}
            disabled={!jsonInput.trim()}
            className="w-full bg-blue-600 hover:bg-blue-500 disabled:bg-slate-600
                       disabled:cursor-not-allowed text-white rounded px-3 py-2
                       font-medium transition-colors text-xs"
          >
            Parse JSON
          </button>
        </div>
      )}

      {/* Proposal preview — every field can be edited before committing */}
      {proposal && !committed && (
        <div className="space-y-3 border border-slate-600 rounded-lg p-3">
          <div className="flex justify-between items-center">
            <p className="text-slate-300 font-medium text-xs">Review and edit before committing</p>
            {edited && (
              <button onClick={() => { setProposal(JSON.parse(original)); setNotice(null) }}
                      className="text-xs text-amber-400 hover:text-amber-300">↺ Reset edits</button>
            )}
          </div>
          {notice && <p className="text-amber-500 text-xs">{notice}</p>}

          <div className="space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span className={`text-xs px-2 py-0.5 rounded-full text-white
                ${TYPE_COLOURS[proposal.event?.type] ?? "bg-slate-500"}`}>
                {proposal.event?.type?.replace("_", " ")}
              </span>
              <EditSelect value={proposal.event?.type} options={Object.keys(TYPE_COLOURS)}
                          onSave={(v) => setEvent("type", v)} />
              <EditText value={proposal.event?.date} className="text-slate-400 text-xs"
                        placeholder="date" onSave={(v) => setEvent("date", v)}
                        validate={(v) => DATE_RE.test(v.trim()) ? null : "Use the format 2026-03-14"} />
            </div>
            <p className="text-white font-medium">
              <EditText value={proposal.event?.label} onSave={(v) => setEvent("label", v)}
                        validate={(v) => v.trim() ? null : "Label can't be empty"} />
            </p>
            <p className="text-slate-400 text-xs leading-relaxed">
              <EditText value={proposal.event?.description} multiline
                        onSave={(v) => setEvent("description", v)} />
            </p>
          </div>

          {/* Affected nodes */}
          <div>
            <p className="text-slate-500 text-xs mb-1">
              Affected nodes ({proposal.event?.affected_nodes?.length ?? 0}) — ✕ removes one
            </p>
            <div className="flex flex-wrap gap-1">
              {proposal.event?.affected_nodes?.map(id => (
                <span key={id}
                  className="text-xs bg-amber-500 bg-opacity-20 text-amber-300
                             border border-amber-500 border-opacity-40 px-2 py-0.5 rounded">
                  {id}
                  <button onClick={() => removeAffected(id)} title="Remove from this event"
                          className="ml-1.5 text-amber-500 hover:text-red-400">✕</button>
                </span>
              ))}
            </div>
          </div>

          {/* New nodes */}
          {proposal.new_nodes?.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-slate-500 text-xs">New nodes ({proposal.new_nodes.length})</p>
              {proposal.new_nodes.map((n, i) => (
                <div key={n.id + i} className="bg-slate-700 rounded px-2 py-1.5 text-xs text-slate-300 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="text-white font-medium flex-1 min-w-0">
                      <EditText value={n.label} onSave={(v) => setNode(i, "label", v)}
                                validate={(v) => v.trim() ? null : "Label can't be empty"} />
                    </span>
                    <EditSelect value={n.type} options={NODE_TYPES} onSave={(v) => setNode(i, "type", v)} />
                    <button onClick={() => removeNode(i)} title="Remove this node"
                            className="text-slate-500 hover:text-red-400">✕</button>
                  </div>
                  <p className="text-slate-600 font-mono">{n.id}</p>
                  <p className="text-slate-400">
                    <EditText value={n.description} multiline placeholder="add a description"
                              onSave={(v) => setNode(i, "description", v)} />
                  </p>
                </div>
              ))}
            </div>
          )}

          {/* New edges */}
          {proposal.new_edges?.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-slate-500 text-xs">New edges ({proposal.new_edges.length})</p>
              {proposal.new_edges.map((e, i) => (
                <div key={i} className="bg-slate-700 rounded px-2 py-1.5 text-xs text-slate-300 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate">{e.source}</span>
                    <span className={e.direction === 1 ? "text-emerald-400" : "text-red-400"}>→</span>
                    <span className="truncate flex-1">{e.target}</span>
                    <button onClick={() => removeEdge(i)} title="Remove this edge"
                            className="text-slate-500 hover:text-red-400">✕</button>
                  </div>
                  <div className="text-slate-400">
                    <EditText value={e.label} placeholder="edge label" onSave={(v) => setEdge(i, "label", v)} />
                  </div>
                  <div className="flex items-center gap-3 flex-wrap text-slate-500">
                    <button onClick={() => setEdge(i, "direction", e.direction === 1 ? -1 : 1)}
                            className="border border-slate-600 hover:border-slate-400 rounded px-1.5 py-0.5"
                            title="Flip direction: positive means A up → B up">
                      {e.direction === 1 ? "positive (+)" : "negative (−)"}
                    </button>
                    <label className="flex items-center gap-1">lag
                      <input type="number" min="0" value={e.lag_days ?? ""}
                             onChange={(ev) => setEdge(i, "lag_days", ev.target.value === "" ? undefined : Math.max(0, parseInt(ev.target.value, 10) || 0))}
                             className="w-14 bg-slate-800 border border-slate-600 text-slate-200 rounded px-1 py-0.5" />d
                    </label>
                    <label className="flex items-center gap-1">conf
                      <select value={e.confidence ?? 2}
                              onChange={(ev) => setEdge(i, "confidence", parseInt(ev.target.value, 10))}
                              className="bg-slate-800 border border-slate-600 text-slate-200 rounded px-1 py-0.5">
                        {[1, 2, 3].map(c => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </label>
                  </div>
                  <div className="text-slate-500">
                    <EditText value={e.notes} multiline placeholder="add notes" onSave={(v) => setEdge(i, "notes", v)} />
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Reasoning (read-only context, not committed to the graph) */}
          {proposal.reasoning && (
            <div className="bg-slate-700 rounded p-2">
              <p className="text-slate-500 text-xs mb-1">Reasoning</p>
              <p className="text-slate-300 text-xs leading-relaxed">
                {proposal.reasoning}
              </p>
            </div>
          )}

          {/* Error */}
          {error && (
            <p className="text-red-400 text-xs">{error}</p>
          )}

          {/* Actions */}
          <div className="flex gap-2">
            <button
              onClick={handleCommit}
              disabled={committing}
              className="flex-1 bg-emerald-600 hover:bg-emerald-500
                         disabled:bg-slate-600 text-white rounded px-3 py-2
                         font-medium transition-colors text-xs"
            >
              {committing ? "Committing…" : edited ? "✓ Commit edited version" : "✓ Commit to graph"}
            </button>
            <button
              onClick={() => { setProposal(null); setOriginal(null); setNotice(null); setJsonInput("") }}
              className="px-3 py-2 text-slate-400 hover:text-white
                         transition-colors text-xs"
            >
              Discard
            </button>
          </div>
        </div>
      )}

      {/* Success */}
      {committed && (
        <div className="bg-emerald-900 bg-opacity-30 border border-emerald-700
                        rounded p-3 text-emerald-400 text-xs text-center space-y-1">
          <p className="font-medium">✓ Committed to graph</p>
          <p>Reload the page to see the new event in the Events panel.</p>
          <button
            onClick={() => { setCommitted(false); setJsonInput(""); setProposal(null); setStep(1) }}
            className="text-emerald-300 underline"
          >
            Add another event
          </button>
        </div>
      )}
    </div>
  )
}