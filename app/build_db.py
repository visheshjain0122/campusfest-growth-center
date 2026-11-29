"""Load the CampusFest attendee workbook into a clean SQLite DB.

Cleaning rules (from the source Read me / Field guide):
- Exact repeated stable IDs are import copies -> keep one.
- person_id is identity (names repeat).
- Status/targets are full-state versions -> pick latest effective_at <= as-of.
- Attendance = distinct external person with an admitted + verified check-in.
- Spend is net (negative rows are vendor credits).
"""
import sqlite3, sys, pandas as pd

SRC = sys.argv[1] if len(sys.argv) > 1 else "source/attendee.xlsx"
DB = sys.argv[2] if len(sys.argv) > 2 else "growth.db"

SHEETS = {
    "Event": ("event", None),
    "Targets": ("targets", None),
    "Campaigns": ("campaigns", "campaign_id"),
    "Daily Marketing": ("daily_marketing", "activity_id"),
    "People": ("people", "person_id"),
    "Interest and Engagement": ("interactions", "interaction_id"),
    "Registrations": ("registrations", "registration_id"),
    "Registration History": ("registration_history", "history_id"),
    "Check-ins": ("checkins", "event_id"),
}

def main():
    x = pd.read_excel(SRC, sheet_name=None)
    con = sqlite3.connect(DB)
    log = []
    for sheet, (table, key) in SHEETS.items():
        d = x[sheet].copy()
        n0 = len(d)
        if key:
            d = d.drop_duplicates(subset=key, keep="first")
        for c in d.columns:
            if pd.api.types.is_datetime64_any_dtype(d[c]):
                d[c] = d[c].dt.strftime("%Y-%m-%d %H:%M:%S")
        d.to_sql(table, con, if_exists="replace", index=False)
        log.append((table, n0, len(d), n0 - len(d)))
    con.executescript("""
    CREATE INDEX IF NOT EXISTS ix_ck_person ON checkins(person_id);
    CREATE INDEX IF NOT EXISTS ix_rh_reg ON registration_history(registration_id, effective_at);
    CREATE INDEX IF NOT EXISTS ix_dm ON daily_marketing(campaign_id, activity_date);
    CREATE INDEX IF NOT EXISTS ix_int ON interactions(person_id, event_type);
    """)
    con.commit()
    for t in log:
        print(f"{t[0]:22s} rows {t[1]:6d} -> {t[2]:6d}  (dropped {t[3]} import copies)")

if __name__ == "__main__":
    main()
