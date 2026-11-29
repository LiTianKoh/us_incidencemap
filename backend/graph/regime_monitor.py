"""
Regime monitor — a daily, provisional read of the current US regime.

The official regime (graph/regimes.py) is computed from month-end values of FEDFUNDS
and VIX. FEDFUNDS is published monthly, so a mid-month Fed move does not show up
until the next month's print, and the data is only as fresh as the last full ingest.
This module adds:

  nowcast   a DAILY classification from the latest VIX close and the daily effective
            fed funds rate (FRED series DFF), using the same thresholds as regimes.py.
            It is provisional until month-end and may differ from the official regime.
  hysteresis  risk_off switches on above VIX_THRESHOLD but only off again below
            VIX_EXIT, so a VIX hovering near 28 does not flip the label every day.
  staleness   the as-of date of each input and a warning when it is too old.
  refresh   an incremental pull of the last few weeks of VIX / DFF / FEDFUNDS (no full
            re-ingest). Failures are recorded, never raised.

Nothing here changes the official regime or the edge statistics; those are still
derived from monthly data (see graph/regimes.py and graph/enrichment.py).
"""

import json
import os
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pandas as pd

from data.db import get_conn
from graph.regimes import (
    VIX_THRESHOLD, ZIRP_THRESHOLD, HIKE_DELTA_THRESHOLD, EASE_DELTA_THRESHOLD,
    get_current_regime, _load_fed_funds,
)

VIX_EXIT        = 25.0     # risk_off ends only when VIX closes below this (hysteresis)
LOOKBACK_DAYS   = 91       # "3 months" for the fed funds change
HISTORY_DAYS    = 180      # daily history returned for the strip
STALE_VIX_DAYS  = 4        # covers a weekend plus one holiday
STALE_DFF_DAYS  = 7        # DFF is published with a short lag
REFRESH_MIN_GAP = 60       # minutes between automatic refresh attempts
INITIAL_PULL    = 400      # days pulled when a series is not in the database yet

STATE_PATH = Path(__file__).parent.parent / "data" / "regime_monitor_state.json"


# ── Data access ──────────────────────────────────────────────────────────────

def _load_daily_vix() -> pd.Series:
    conn = get_conn()
    df = conn.execute(
        "SELECT date, close FROM prices WHERE node_id = 'vix' ORDER BY date").fetchdf()
    conn.close()
    if df.empty:
        return pd.Series(dtype=float)
    return pd.Series(df["close"].values, index=pd.to_datetime(df["date"]), name="vix").dropna()


def _load_daily_dff() -> pd.Series:
    conn = get_conn()
    df = conn.execute(
        "SELECT date, value FROM macro WHERE series_id = 'DFF' ORDER BY date").fetchdf()
    conn.close()
    if df.empty:
        return pd.Series(dtype=float)
    return pd.Series(df["value"].values, index=pd.to_datetime(df["date"]), name="dff").dropna()


# ── Classification ───────────────────────────────────────────────────────────

def classify_daily(vix: pd.Series, fed: pd.Series) -> pd.DataFrame:
    """
    Daily regime labels on the VIX trading days.

    `fed` is any fed funds series with a date index (daily DFF, or the monthly
    FEDFUNDS as a fallback); it is forward-filled onto each VIX date, and its
    3-month change is the level now minus the level LOOKBACK_DAYS earlier.
    Priority matches regimes.py: risk_off > zirp > hiking > easing > normal.
    """
    vix = vix.dropna().sort_index()
    if vix.empty:
        return pd.DataFrame(columns=["vix", "fed", "fed_delta", "risk_off", "regime"])

    fed = fed.dropna().sort_index()
    now  = fed.reindex(vix.index, method="ffill")
    then = fed.reindex(vix.index - pd.Timedelta(days=LOOKBACK_DAYS), method="ffill")
    delta = pd.Series(now.values - then.values, index=vix.index)

    state, risk_off, labels = False, [], []
    for d, v in vix.items():
        if state:
            state = v >= VIX_EXIT          # stay risk_off until VIX closes below the exit level
        else:
            state = v > VIX_THRESHOLD
        risk_off.append(state)

        f, dl = now.loc[d], delta.loc[d]
        if state:
            labels.append("risk_off")
        elif pd.notna(f) and f < ZIRP_THRESHOLD:
            labels.append("zirp")
        elif pd.notna(dl) and dl > HIKE_DELTA_THRESHOLD:
            labels.append("hiking")
        elif pd.notna(dl) and dl < EASE_DELTA_THRESHOLD:
            labels.append("easing")
        else:
            labels.append("normal")

    return pd.DataFrame({"vix": vix.values, "fed": now.values, "fed_delta": delta.values,
                         "risk_off": risk_off, "regime": labels}, index=vix.index)


def _age_days(ts, today: date):
    return None if ts is None else (today - ts.date()).days


def build_monitor(vix: pd.Series, dff: pd.Series, monthly_fed: pd.Series,
                  official: dict, today: date = None) -> dict:
    """Assemble the monitor payload from already-loaded inputs (pure; easy to test)."""
    today = today or date.today()
    if dff is not None and len(dff) > 0:
        fed, fed_source = dff, "DFF (daily effective rate)"
    else:
        fed, fed_source = monthly_fed, "FEDFUNDS (monthly — may lag the latest Fed move)"

    daily = classify_daily(vix, fed)
    if daily.empty:
        return {"available": False, "reason": "No VIX data in the database — run the ingest first.",
                "official": official}

    last = daily.iloc[-1]
    regime = last["regime"]
    run = 1
    for lab in daily["regime"].iloc[::-1].iloc[1:]:
        if lab != regime:
            break
        run += 1
    since = daily.index[-run]

    vix_date = vix.dropna().index[-1]
    dff_date = dff.dropna().index[-1] if dff is not None and len(dff.dropna()) else None

    stale = []
    if _age_days(vix_date, today) > STALE_VIX_DAYS:
        stale.append({"input": "VIX", "as_of": vix_date.strftime("%Y-%m-%d"),
                      "age_days": _age_days(vix_date, today), "limit_days": STALE_VIX_DAYS})
    if dff_date is None:
        stale.append({"input": "DFF", "as_of": None, "age_days": None, "limit_days": STALE_DFF_DAYS,
                      "note": "no daily fed funds data — using monthly FEDFUNDS"})
    elif _age_days(dff_date, today) > STALE_DFF_DAYS:
        stale.append({"input": "DFF", "as_of": dff_date.strftime("%Y-%m-%d"),
                      "age_days": _age_days(dff_date, today), "limit_days": STALE_DFF_DAYS})

    v, fl, dl = float(last["vix"]), float(last["fed"]), float(last["fed_delta"])
    in_risk_off = bool(last["risk_off"])
    watch = []
    if in_risk_off:
        if v < VIX_EXIT + 2:
            watch.append(f"VIX {v:.1f} is close to the risk-off exit ({VIX_EXIT:.0f}); the label may clear soon.")
    elif v > VIX_THRESHOLD - 3:
        watch.append(f"VIX {v:.1f} is within 3 points of the risk-off trigger ({VIX_THRESHOLD:.0f}).")
    if regime != "hiking" and dl > HIKE_DELTA_THRESHOLD - 0.10 and not in_risk_off:
        watch.append(f"Fed funds are up {dl:+.2f} pp over 3 months; hiking triggers above +{HIKE_DELTA_THRESHOLD:.2f}.")
    if regime != "easing" and dl < EASE_DELTA_THRESHOLD + 0.10 and not in_risk_off:
        watch.append(f"Fed funds are down {dl:+.2f} pp over 3 months; easing triggers below {EASE_DELTA_THRESHOLD:.2f}.")
    if fl < ZIRP_THRESHOLD + 0.25 and regime != "zirp" and not in_risk_off:
        watch.append(f"Fed funds at {fl:.2f}% are near the ZIRP line ({ZIRP_THRESHOLD:.2f}%).")

    hist = daily.iloc[-HISTORY_DAYS:]
    return {
        "available": True,
        "today": today.strftime("%Y-%m-%d"),
        "official": official,
        "nowcast": {
            "regime": regime, "since": since.strftime("%Y-%m-%d"), "days_in_regime": run,
            "provisional": True,
            "vix": round(v, 2), "fed": round(fl, 3), "fed_delta_3m": round(dl, 3),
            "fed_source": fed_source,
        },
        "diverges": regime != official.get("regime"),
        "as_of": {"vix": vix_date.strftime("%Y-%m-%d"),
                  "dff": dff_date.strftime("%Y-%m-%d") if dff_date is not None else None},
        "stale": stale,
        "watch": watch,
        "thresholds": {"vix_trigger": VIX_THRESHOLD, "vix_exit": VIX_EXIT, "zirp": ZIRP_THRESHOLD,
                       "hike_delta": HIKE_DELTA_THRESHOLD, "ease_delta": EASE_DELTA_THRESHOLD},
        "history": [{"date": d.strftime("%Y-%m-%d"), "regime": r, "vix": round(float(x), 1)}
                    for d, r, x in zip(hist.index, hist["regime"], hist["vix"])],
    }


def monitor() -> dict:
    """Current monitor payload from the database, plus the last refresh status."""
    out = build_monitor(_load_daily_vix(), _load_daily_dff(), _load_fed_funds(),
                        get_current_regime())
    out["refresh"] = _read_state()
    return out


# ── Refresh ──────────────────────────────────────────────────────────────────

def _read_state() -> dict:
    try:
        return json.loads(STATE_PATH.read_text())
    except Exception:
        return {}


def _write_state(state: dict) -> None:
    try:
        STATE_PATH.write_text(json.dumps(state, indent=2))
    except Exception:
        pass   # best effort: the monitor must never fail because of this file


def _fetch_vix(start: date) -> pd.Series:
    import yfinance as yf
    df = yf.download("^VIX", start=start.strftime("%Y-%m-%d"),
                     end=(date.today() + timedelta(days=1)).strftime("%Y-%m-%d"),
                     auto_adjust=True, progress=False)
    if df.empty:
        return pd.Series(dtype=float)
    if isinstance(df.columns, pd.MultiIndex):
        df.columns = df.columns.get_level_values(0)
    s = df["Close"].dropna()
    s.index = pd.to_datetime(s.index)
    return s


def _fetch_fred(series_id: str, start: date) -> pd.Series:
    from fredapi import Fred
    key = os.getenv("FRED_API_KEY")
    if not key:
        # ingest.py loads backend/.env on import; do the same here without importing the heavy module
        from dotenv import load_dotenv
        load_dotenv(Path(__file__).parent.parent / ".env")
        key = os.getenv("FRED_API_KEY")
    if not key:
        raise RuntimeError("FRED_API_KEY is not set in backend/.env")
    s = Fred(api_key=key).get_series(series_id, observation_start=start.strftime("%Y-%m-%d"))
    s = s.dropna()
    s.index = pd.to_datetime(s.index)
    return s


def _last_date(conn, sql: str):
    row = conn.execute(sql).fetchone()
    return None if not row or row[0] is None else pd.Timestamp(row[0]).date()


def _upsert(conn, table: str, key_col: str, key: str, value_col: str,
            series: pd.Series, start: date) -> int:
    """Replace rows of one series from `start` onward with the freshly fetched ones."""
    s = series[series.index >= pd.Timestamp(start)]
    if s.empty:
        return 0
    df = pd.DataFrame({key_col: key, "date": s.index.date, value_col: s.values.astype(float)})
    conn.execute(f"DELETE FROM {table} WHERE {key_col} = ? AND date >= ?", [key, start])
    conn.register("incoming_rows", df)
    conn.execute(f"INSERT INTO {table} SELECT {key_col}, date, {value_col} FROM incoming_rows")
    conn.unregister("incoming_rows")
    return len(df)


def refresh(fetch_vix=None, fetch_fred=None, today: date = None) -> dict:
    """
    Incrementally pull the latest VIX (Yahoo), DFF and FEDFUNDS (FRED). Each source is
    independent: one failing does not stop the others. Returns what happened per source.
    `fetch_vix(start)` / `fetch_fred(series_id, start)` can be injected for testing.
    """
    fetch_vix  = fetch_vix  or _fetch_vix
    fetch_fred = fetch_fred or _fetch_fred
    today = today or date.today()
    result = {"at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "sources": {}}

    conn = get_conn()
    try:
        plans = [
            ("VIX", "prices", "node_id", "vix", "close",
             "SELECT max(date) FROM prices WHERE node_id = 'vix'", 7,
             lambda st: fetch_vix(st)),
            ("DFF", "macro", "series_id", "DFF", "value",
             "SELECT max(date) FROM macro WHERE series_id = 'DFF'", 14,
             lambda st: fetch_fred("DFF", st)),
            ("FEDFUNDS", "macro", "series_id", "FEDFUNDS", "value",
             "SELECT max(date) FROM macro WHERE series_id = 'FEDFUNDS'", 120,
             lambda st: fetch_fred("FEDFUNDS", st)),
        ]
        for name, table, key_col, key, val_col, last_sql, overlap, fetch in plans:
            try:
                last = _last_date(conn, last_sql)
                start = (last - timedelta(days=overlap)) if last else today - timedelta(days=INITIAL_PULL)
                data = fetch(start)
                # The pull deliberately overlaps already-stored days, so a healthy source is never
                # empty. Empty means the source is unreachable or the key/ticker is wrong.
                if data is None or len(data) == 0:
                    raise RuntimeError("source returned no rows (unreachable, or no access)")
                n = _upsert(conn, table, key_col, key, val_col, data, start)
                new_last = _last_date(conn, last_sql)
                result["sources"][name] = {"ok": True, "rows": n,
                                           "latest": new_last.strftime("%Y-%m-%d") if new_last else None}
            except Exception as e:
                result["sources"][name] = {"ok": False, "error": str(e)[:200]}
    finally:
        conn.close()

    result["ok"] = all(s["ok"] for s in result["sources"].values())
    _write_state(result)
    return result


def refresh_if_due(min_gap_minutes: int = REFRESH_MIN_GAP, **kw) -> dict:
    """Refresh unless one was attempted within the last `min_gap_minutes`."""
    st = _read_state()
    if st.get("at"):
        try:
            last = datetime.fromisoformat(st["at"])
            if datetime.now(timezone.utc) - last < timedelta(minutes=min_gap_minutes):
                return {"skipped": True, "reason": "refreshed recently", **st}
        except Exception:
            pass
    return refresh(**kw)


if __name__ == "__main__":
    import pprint
    print("Refreshing…")
    pprint.pprint(refresh())
    m = monitor()
    pprint.pprint({k: v for k, v in m.items() if k != "history"})
