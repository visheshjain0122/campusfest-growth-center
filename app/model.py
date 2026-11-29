"""Slide-1 target model. Historical channel funnels come from growth.db (as of 2025-04-20).

Response curve per channel (assumption): registrations(s) = R0 * (s / S0) ** beta
  beta < 1 => diminishing returns; cutting a channel removes its *worst* marginal spend first.
Visitors = registrations * show_rate (+ show-rate lift) + walk-ins.
Budget is allocated by equalising marginal visitors per rupee, subject to per-channel caps
(operational limits such as ambassador headcount).
"""
import json, sys
sys.path.insert(0, "app")
import metrics

def history(db="growth.db", as_of="2025-04-20"):
    con = metrics.connect(db)
    rows = metrics.campaign_funnel(con, as_of)
    tot = metrics.totals(con, as_of)
    return {r["campaign_name"]: r for r in rows}, tot

def allocate(hist, budget, beta, caps, floors, show_lift, extra_channels=()):
    names = list(hist)
    alloc = {n: max(floors.get(n, 0), 1.0) for n in names}
    step = 500.0
    def visitors(n, s):
        h = hist[n]
        regs = h["registered"] * (s / h["spend"]) ** beta
        return regs * min(h["show_rate"] + show_lift.get(n, 0), 0.95)
    remaining = budget - sum(alloc.values())
    while remaining >= step:
        best, gain = None, 0
        for n in names:
            if alloc[n] + step > caps.get(n, 1e12):
                continue
            g = visitors(n, alloc[n] + step) - visitors(n, alloc[n])
            if g > gain:
                best, gain = n, g
        for x in extra_channels:  # fixed-cost programmes evaluated separately
            pass
        if best is None:
            break
        alloc[best] += step
        remaining -= step
    out = {n: {"spend": round(alloc[n]), "visitors": visitors(n, alloc[n])} for n in names}
    return out

def scenario(name, hist, tot, budget, beta, cap_mult, show_lift, walkins, extra=None):
    caps = {n: h["spend"] * cap_mult.get(n, 2.0) for n, h in hist.items()}
    floors = {n: h["spend"] * 0.3 for n, h in hist.items()}  # keep every channel alive for learning
    extra = extra or {}
    alloc = allocate(hist, budget - extra.get("cost", 0), beta, caps, floors, show_lift)
    v = sum(a["visitors"] for a in alloc.values()) + walkins + extra.get("visitors", 0)
    return {"scenario": name, "budget": budget, "beta": beta, "visitors": round(v),
            "walkins": walkins, "extra": extra,
            "alloc": {n: {"spend": a["spend"], "visitors": round(a["visitors"])} for n, a in alloc.items()}}

if __name__ == "__main__":
    hist, tot = history()
    BUDGET = 300000  # revised approved budget (source: Targets, 15 Mar 2025)
    # sanity: same spend as history, beta irrelevant -> reproduces actual
    same = sum(h["registered"] * h["show_rate"] for h in hist.values()) + tot["walkin_visitors"]
    print("reproduce history:", round(same), "actual", tot["visitors"])

    caps = {"Campus Ambassadors": 2.0, "Student Referrals": 2.5, "College Partnerships": 2.5,
            "Organic Search": 2.0, "Community Groups": 2.0, "Paid Social": 1.0, "Creator Partners": 1.0}

    W = tot["walkin_visitors"]
    showup = {"name": "Show-up engine", "cost": 10000, "visitors": 0}  # effect enters via show-rate lift
    # contingents: 30 colleges x 25 confirmed x 80% show = 600 visitors for 40k (assumption, no 2025 data)
    both = {"name": "Show-up engine + College contingents", "cost": 50000, "visitors": 30 * 25 * 0.80}
    lift_base = {n: 0.04 for n in hist} | {"Paid Social": 0.08, "Creator Partners": 0.08}
    lift_str = {n: 0.06 for n in hist} | {"Paid Social": 0.12, "Creator Partners": 0.12}
    steps = [
        scenario("Reallocation", hist, tot, BUDGET, 0.6, caps, {}, W, showup),
        scenario("Base", hist, tot, BUDGET, 0.6, caps, lift_base, W, showup),
        scenario("+ College contingents", hist, tot, BUDGET, 0.6, caps, lift_base, W, both),
        scenario("+ Stronger show-up lift", hist, tot, BUDGET, 0.6, caps, lift_str, W, both),
        scenario("+ Less saturation (beta 0.7)", hist, tot, BUDGET, 0.7, caps, lift_str, W, both),
        scenario("Stretch", hist, tot, BUDGET, 0.7, caps, lift_str, 200, both),
        scenario("Downside (beta 0.4)", hist, tot, BUDGET, 0.4, caps, lift_base, W, showup),
        scenario("Downside, no lift", hist, tot, BUDGET, 0.4, caps, {}, W, showup),
    ]
    res = {"history": {"visitors": tot["visitors"], "spend": tot["spend"], "registered": tot["registered"]},
           "scenarios": steps}
    for s in res["scenarios"]:
        print(s["scenario"], s["visitors"], "CPV", round(s["budget"] / s["visitors"]))
        for n, a in s["alloc"].items():
            print(f"   {n:22s} {a['spend']:7d} {a['visitors']:5d}")
    json.dump(res, open("model_out.json", "w"), indent=1)
