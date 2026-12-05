"""
Load the Caldara-Iacoviello Geopolitical Risk (GPR) index into the macro table.

The file is a manual download (it is not on FRED): get the monthly data
(data_gpr_export.xls) from https://www.matteoiacoviello.com/gpr.htm and drop it in
backend/data/gpr/ (or pass the path). Then:

    python -m data.gpr                 # picks the newest file in data/gpr/
    python -m data.gpr path/to/file.xls
    python -m graph.enrichment         # re-measure edges

It is stored as macro series "GPR" (global index). The graph node it feeds is set in
data.ingest.LOCAL_MAP. Note this is the GLOBAL index, used as the stand-in for
mideast_geopolitical_risk; that substitution is an assumption.
"""
import sys
from pathlib import Path

import pandas as pd

from data.db import get_conn, init_db
from data.ingest import START_DATE, LOCAL_MAP

GPR_DIR = Path(__file__).parent / "gpr"
SERIES_ID = "GPR"
MIN_ROWS = 120          # 10 years of months; anything shorter is the wrong file


def _find_file(arg: str | None) -> Path:
    if arg:
        p = Path(arg).expanduser()
        if not p.is_file():
            raise SystemExit(f"File not found: {p}")
        return p
    files = [f for ext in ("xls", "xlsx", "csv") for f in GPR_DIR.glob(f"*.{ext}")]
    if not files:
        raise SystemExit(f"No GPR file found. Put the downloaded file in {GPR_DIR}/ or pass its path.")
    return max(files, key=lambda f: f.stat().st_mtime)


def _read(path: Path) -> pd.DataFrame:
    if path.suffix.lower() == ".csv":
        return pd.read_csv(path)
    try:
        return pd.read_excel(path)
    except ImportError as e:      # old .xls needs xlrd, .xlsx needs openpyxl
        raise SystemExit(f"Missing Excel reader: {e}\nFix: pip install xlrd openpyxl")


def parse_gpr(df: pd.DataFrame) -> pd.DataFrame:
    """Return DataFrame(date, value) of monthly GPR since START_DATE. Raises ValueError if unusable."""
    cols = {str(c).strip().lower(): c for c in df.columns}
    if "gpr" not in cols:
        raise ValueError(f"no 'GPR' column (found: {list(df.columns)[:8]})")
    dcol = cols.get("month") or cols.get("date")
    if dcol is None:
        raise ValueError("no 'month' or 'date' column")
    raw = df[dcol].astype(str).str.strip()
    # "1985M01" style as well as ordinary dates
    dates = pd.to_datetime(raw.str.replace(r"^(\d{4})M(\d{2})$", r"\1-\2-01", regex=True), errors="coerce")
    out = pd.DataFrame({"date": dates, "value": pd.to_numeric(df[cols["gpr"]], errors="coerce")}).dropna()
    out = out[(out["value"] > 0) & (out["date"] >= pd.Timestamp(START_DATE))]
    out["date"] = out["date"].dt.to_period("M").dt.to_timestamp().dt.date    # month start
    out = out.drop_duplicates("date", keep="last").sort_values("date")
    if len(out) < MIN_ROWS:
        raise ValueError(f"only {len(out)} usable monthly rows since {START_DATE} (expected {MIN_ROWS}+); wrong file?")
    return out.reset_index(drop=True)


def load(path_arg: str | None = None) -> int:
    init_db()
    path = _find_file(path_arg)
    df = parse_gpr(_read(path))
    df["series_id"] = SERIES_ID
    conn = get_conn()
    conn.execute("DELETE FROM macro WHERE series_id = ?", [SERIES_ID])
    conn.execute("INSERT INTO macro SELECT series_id, date, value FROM df")
    conn.close()
    node = next((n for n, s in LOCAL_MAP.items() if s == SERIES_ID), "?")
    print(f"OK  {path.name}: {len(df)} months, {df['date'].iloc[0]} to {df['date'].iloc[-1]}"
          f" -> macro '{SERIES_ID}' (node {node})")
    print("Next: python -m graph.enrichment   (then python -m graph.backtest, restart backend)")
    return len(df)


if __name__ == "__main__":
    try:
        load(sys.argv[1] if len(sys.argv) > 1 else None)
    except ValueError as e:
        raise SystemExit(f"Cannot use this file: {e}")
