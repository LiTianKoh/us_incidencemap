"""
Portfolio replay — how would THIS portfolio have fared in past stress episodes,
as the model predicted vs. as it actually happened?

For each episode in backtest.EPISODES the source shock is the realised move of the
source node over the window (as in the episode backtest). The prediction uses only
betas fitted before the episode (point-in-time). The "realised" P&L is each holding's
mapped node's actual move over the same window (equity-like: its return; bonds:
-duration x yield change). Node moves are proxies for the ticker's own price.

Reported per episode:
  predicted_pnl      model P&L on holdings that have a modelled path
  realised_modelled  realised P&L on those same holdings (like for like)
  realised_outside   realised P&L on holdings the model could not reach — loss the
                     model was blind to
  sign_hit           did predicted and realised_modelled agree in sign?
Holdings with no node data in the window are listed as skipped, never dropped silently.
"""
from graph.backtest import (EPISODES, _monthly, _pit_betas, _load_edges, RATE_NODES, pd)
from graph.portfolio import portfolio_shock


def _realised_native(node_id, window):
    chg = _monthly(node_id)
    if chg is None:
        return None
    w = chg.loc[window]
    return None if w.empty else float(w.sum())


def portfolio_replay(holdings: list, regime: str = "all", max_hops: int = 2) -> dict:
    edges = _load_edges()
    out = []
    for name, source, start, end in EPISODES:
        s_chg = _monthly(source)
        window = slice(pd.Period(start, "M").end_time.normalize(),
                       pd.Period(end,   "M").end_time.normalize())
        cutoff = pd.Period(start, "M").start_time - pd.Timedelta(days=1)
        if s_chg is None or s_chg.loc[window].empty:
            out.append({"name": name, "window": f"{start} to {end}", "error": "no source data in window"})
            continue
        shock_real = float(s_chg.loc[window].sum()) * 100.0
        betas = _pit_betas(cutoff, edges)
        res = portfolio_shock(holdings, source, shock_real=shock_real, regime=regime,
                              max_hops=max_hops, betas=betas)

        rows, skipped = [], []
        pred_tot = real_mod = real_out = 0.0
        for h in res["holdings"]:
            node = h["node"]
            nat = _realised_native(node, window)
            if nat is None:
                skipped.append({"ticker": h["ticker"], "reason": "no data in window"}); continue
            if node in RATE_NODES:
                if h.get("duration") is None:
                    skipped.append({"ticker": h["ticker"], "reason": "bond needs a duration"}); continue
                real_pnl = h["value"] * (-h["duration"] * nat / 100.0)
            else:
                real_pnl = h["value"] * nat
            modelled = h["status"] == "ok"
            if modelled:
                pred_tot += h["pnl"]; real_mod += real_pnl
            else:
                real_out += real_pnl
            rows.append({"ticker": h["ticker"], "node": node, "modelled": modelled,
                         "predicted": round(h["pnl"]) if modelled else None,
                         "realised": round(real_pnl)})
        tv = res["total_value"] or 0
        out.append({
            "name": name, "window": f"{start} to {end}", "source": source,
            "source_move": round(shock_real, 2),
            "unit": "bps" if source in RATE_NODES else "%",
            "betas_through": str(cutoff.date()),
            "predicted_pnl": round(pred_tot), "realised_modelled": round(real_mod),
            "realised_outside": round(real_out),
            "predicted_pct": round(pred_tot / tv * 100, 2) if tv else None,
            "realised_total_pct": round((real_mod + real_out) / tv * 100, 2) if tv else None,
            "sign_hit": (pred_tot * real_mod > 0) if pred_tot and real_mod else None,
            "n_modelled": sum(r["modelled"] for r in rows), "n_holdings": len(res["holdings"]),
            "skipped": skipped, "holdings": rows,
        })
    scored = [e for e in out if e.get("sign_hit") is not None]
    return {
        "regime": regime, "max_hops": max_hops, "episodes": out,
        "sign_hits": sum(e["sign_hit"] for e in scored), "sign_scored": len(scored),
        "note": "Realised P&L uses each holding's mapped node as a price proxy, not the ticker's own history.",
    }
