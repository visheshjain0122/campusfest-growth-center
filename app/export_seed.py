"""Export the RAW source workbook (duplicates kept, so the app's own cleaning is exercised)
to a compact columnar JSON seed for the web app. Display-name columns that are derivable
from IDs are dropped, except person_name on People."""
import json, sys, pandas as pd

SRC = sys.argv[1] if len(sys.argv) > 1 else "source/attendee.xlsx"
OUT = sys.argv[2] if len(sys.argv) > 2 else "web/seed.json"

KEEP = {
    "Event": ("event", ["event_name", "history_start", "history_end", "event_starts_at", "event_ends_at", "currency"]),
    "Targets": ("targets", ["effective_at", "identified_external_people_goal", "registration_goal",
                            "unique_external_visitors_goal", "marketing_budget_inr", "target_version"]),
    "Campaigns": ("campaigns", ["campaign_id", "campaign_name", "channel", "target_audience", "objective",
                                "owner_id", "owner_name", "planned_start_at", "planned_end_at"]),
    "Daily Marketing": ("daily", ["activity_id", "campaign_id", "activity_date", "impressions", "clicks",
                                  "reported_reach", "landing_page_sessions", "registration_starts",
                                  "marketing_spend_inr", "platform"]),
    "People": ("people", ["person_id", "person_name", "person_type", "first_seen_at", "first_touch_source",
                          "first_campaign_id"]),
    "Interest and Engagement": ("interactions", ["interaction_id", "person_id", "campaign_id", "occurred_at", "event_type"]),
    "Registrations": ("registrations", ["registration_id", "person_id", "campaign_id", "registered_at"]),
    "Registration History": ("reg_history", ["history_id", "registration_id", "effective_at", "status"]),
    "Check-ins": ("checkins", ["event_id", "person_id", "registration_id", "campaign_id", "occurred_at",
                               "result", "verification", "source"]),
}

def cell(v):
    if isinstance(v, pd.Timestamp):
        return v.strftime("%Y-%m-%d %H:%M:%S") if (v.hour or v.minute or v.second) else v.strftime("%Y-%m-%d")
    if pd.isna(v):
        return None
    if hasattr(v, "item"):
        return v.item()
    return v

x = pd.read_excel(SRC, sheet_name=None)
seed = {}
for sheet, (name, cols) in KEEP.items():
    d = x[sheet][cols]
    if name in ("targets",):
        d = d.copy(); d["effective_at"] = d["effective_at"].dt.strftime("%Y-%m-%d %H:%M:%S")
    rows = [[cell(v) for v in r] for r in d.itertuples(index=False)]
    seed[name] = {"cols": cols, "rows": rows}
# timestamps that fall exactly on midnight still need full form for comparisons
for t, col in [("people", "first_seen_at"), ("interactions", "occurred_at"), ("registrations", "registered_at"),
               ("reg_history", "effective_at"), ("checkins", "occurred_at"), ("campaigns", "planned_start_at"),
               ("campaigns", "planned_end_at")]:
    i = seed[t]["cols"].index(col)
    for r in seed[t]["rows"]:
        if r[i] and len(r[i]) == 10:
            r[i] += " 00:00:00"
json.dump(seed, open(OUT, "w"), separators=(",", ":"))
print({k: len(v["rows"]) for k, v in seed.items()})
