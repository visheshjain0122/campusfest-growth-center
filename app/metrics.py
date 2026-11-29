"""Snapshot-safe metrics over growth.db. as_of = 'YYYY-MM-DD' means end of that day IST."""
import sqlite3

def _eod(as_of):
    return f"{as_of} 23:59:59"

def connect(db="growth.db"):
    con = sqlite3.connect(db)
    con.row_factory = sqlite3.Row
    return con

def targets(con, as_of):
    return dict(con.execute(
        "SELECT * FROM targets WHERE effective_at<=? ORDER BY effective_at DESC LIMIT 1",
        (_eod(as_of),)).fetchone())

CAMPAIGN_FUNNEL = """
WITH ext AS (SELECT person_id, first_campaign_id FROM people
             WHERE person_type='external' AND first_seen_at<=:t),
regs AS (SELECT r.* FROM registrations r JOIN ext USING(person_id) WHERE r.registered_at<=:t),
st AS (SELECT registration_id, status FROM (
         SELECT registration_id, status,
                ROW_NUMBER() OVER (PARTITION BY registration_id ORDER BY effective_at DESC) rn
         FROM registration_history WHERE effective_at<=:t) WHERE rn=1),
vis AS (SELECT DISTINCT c.person_id FROM checkins c JOIN ext USING(person_id)
        WHERE c.result='admitted' AND c.verification='verified' AND c.occurred_at<=:t),
spend AS (SELECT campaign_id, SUM(marketing_spend_inr) spend, SUM(impressions) impressions,
                 SUM(clicks) clicks, SUM(landing_page_sessions) sessions
          FROM daily_marketing WHERE date(activity_date)<=:d GROUP BY campaign_id)
SELECT c.campaign_id, c.campaign_name, c.channel, c.owner_name,
  COALESCE(s.spend,0) spend, COALESCE(s.impressions,0) impressions, COALESCE(s.clicks,0) clicks,
  COALESCE(s.sessions,0) sessions,
  (SELECT COUNT(*) FROM ext WHERE first_campaign_id=c.campaign_id) identified,
  (SELECT COUNT(DISTINCT person_id) FROM regs WHERE campaign_id=c.campaign_id) registered,
  (SELECT COUNT(*) FROM regs JOIN st USING(registration_id)
     WHERE campaign_id=c.campaign_id AND st.status='confirmed') confirmed,
  (SELECT COUNT(*) FROM regs JOIN st USING(registration_id)
     WHERE campaign_id=c.campaign_id AND st.status='cancelled') cancelled,
  (SELECT COUNT(*) FROM vis JOIN ext USING(person_id) WHERE ext.first_campaign_id=c.campaign_id) visitors
FROM campaigns c LEFT JOIN spend s USING(campaign_id) ORDER BY c.campaign_id
"""

def campaign_funnel(con, as_of):
    rows = [dict(r) for r in con.execute(CAMPAIGN_FUNNEL, {"t": _eod(as_of), "d": as_of})]
    for r in rows:
        r["reg_rate"] = r["registered"] / r["identified"] if r["identified"] else None
        r["show_rate"] = r["visitors"] / r["registered"] if r["registered"] else None
        r["cost_per_visitor"] = r["spend"] / r["visitors"] if r["visitors"] else None
        r["cost_per_reg"] = r["spend"] / r["registered"] if r["registered"] else None
    return rows

def totals(con, as_of):
    t = _eod(as_of)
    q = lambda sql, p=(t,): con.execute(sql, p).fetchone()[0]
    return {
        "identified": q("SELECT COUNT(*) FROM people WHERE person_type='external' AND first_seen_at<=?"),
        "registered": q("""SELECT COUNT(DISTINCT r.person_id) FROM registrations r JOIN people p USING(person_id)
                           WHERE p.person_type='external' AND r.registered_at<=?"""),
        "visitors": q("""SELECT COUNT(DISTINCT c.person_id) FROM checkins c JOIN people p USING(person_id)
                         WHERE p.person_type='external' AND c.result='admitted' AND c.verification='verified'
                         AND c.occurred_at<=?"""),
        "walkin_visitors": q("""SELECT COUNT(DISTINCT c.person_id) FROM checkins c JOIN people p USING(person_id)
                         WHERE p.person_type='external' AND p.first_touch_source='walk_in'
                         AND c.result='admitted' AND c.verification='verified' AND c.occurred_at<=?"""),
        "spend": q("SELECT COALESCE(SUM(marketing_spend_inr),0) FROM daily_marketing WHERE date(activity_date)<=?", (as_of,)),
    }
