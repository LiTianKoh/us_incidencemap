"""
List edges whose MEASURED sign contradicts the direction stored in edges.json, with a
suggested next step for each. Reads data/backtest_results.json (run `python -m graph.backtest`
first). Read-only: it never edits edges.json.

    python -m graph.sign_review

Suggestions are heuristics to speed up a manual review, not verdicts:
  data issue   : an end is an inverted proxy (hy_spreads is the HYG ETF price, which falls when
                 spreads widen) or a proxy driver is used, so the sign may be an artefact.
  likely flip  : the measured sign never changed over the test (0 flips) and the link is
                 predicted well out of sample (corr >= 0.20). The stated direction is probably wrong,
                 or the edge is really a different mechanism. Read the label before flipping.
  unstable     : the fitted sign flipped during the test, so the measured sign is not
                 reliable either way. Leave the stated direction.
  no evidence  : |corr| < 0.10, the data does not contradict the stated direction
                 convincingly. Leave it.
  check by hand: anything else.
"""
import json
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data"
INVERTED_PROXIES = {"hy_spreads"}          # price of an ETF, moves opposite to spreads
STRONG_CORR = 0.20
WEAK_CORR = 0.10


def classify(r: dict) -> tuple[str, str]:
    if r["source"] in INVERTED_PROXIES or r["target"] in INVERTED_PROXIES:
        return "data issue", "hy_spreads is the HYG price, so its sign is inverted vs. spreads"
    if r.get("driver"):
        return "data issue", f"measured on {r['driver']}, an approximation of {r['source']}"
    # corr = correlation of the model's out-of-sample predictions with what happened:
    # positive means the MEASURED relationship held on unseen months.
    corr = r.get("corr") or 0
    flips = r.get("beta_flips") or 0
    if flips > 0:
        return "unstable", f"fitted sign flipped {flips}x during the test"
    if abs(corr) < WEAK_CORR:
        return "no evidence", f"corr = {corr:.2f}, too weak to say the direction is wrong"
    if corr < 0:
        return "unstable", f"corr = {corr:.2f}: predictions went the wrong way out of sample"
    if corr >= STRONG_CORR:
        return "likely flip", f"sign never changed and out-of-sample corr = {corr:.2f}"
    return "check by hand", f"corr = {corr:.2f}, sign steady but modest"


def main() -> None:
    f = DATA / "backtest_results.json"
    if not f.exists():
        raise SystemExit("No backtest_results.json. Run: python -m graph.backtest")
    rows = json.loads(f.read_text())["edges"]
    labels = {(e["source"], e["target"]): e.get("label", "")
              for e in json.loads((DATA / "edges.json").read_text())}
    bad = [r for r in rows if not r["sign_ok"]]
    order = ["likely flip", "check by hand", "data issue", "unstable", "no evidence"]
    items = sorted(((*classify(r), r) for r in bad), key=lambda t: (order.index(t[0]), -(t[2].get("corr") or 0)))
    print(f"{len(bad)} of {len(rows)} tested edges have a measured sign that contradicts the stated direction\n")
    current = None
    for tag, why, r in items:
        if tag != current:
            current = tag; print(f"== {tag} ==")
        stated = "+" if r["direction"] == 1 else "-"
        print(f"  {r['source']} -> {r['target']}   stated {stated}, measured beta {r['beta_median']:+g}, "
              f"corr {r.get('corr')}, conf {r.get('confidence')}, months {r['n_oos']}, {r['verdict']}")
        lab = labels.get((r["source"], r["target"]))
        if lab: print(f"      label: {lab}")
        print(f"      {why}")
    print("\nTo fix an edge: change its direction in the Inspector (undoable), then re-run enrichment and backtest.")


if __name__ == "__main__":
    main()
