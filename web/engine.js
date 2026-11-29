/* CampusFest Growth Center — data + metrics engine (pure functions, no DOM).
   Works in the browser (window.Engine) and in node (module.exports) for tests.
   Rules (from the source Read me):
   - exact repeated stable IDs are import copies -> keep the first
   - person_id is identity; names repeat
   - full-state histories (status, targets): latest version effective at or before the snapshot
   - a selected date means end of that day (IST); nothing after it may appear
   - attendance = distinct external person with an admitted + verified check-in
   - spend is net (negative rows are vendor credits) */
(function (root) {
  "use strict";

  const STATUS = ["interested", "confirmed", "waitlisted", "cancelled"];

  function toObjects(t) {
    const out = new Array(t.rows.length);
    for (let i = 0; i < t.rows.length; i++) {
      const o = {}, r = t.rows[i];
      for (let j = 0; j < t.cols.length; j++) o[t.cols[j]] = r[j];
      out[i] = o;
    }
    return out;
  }
  function dedup(rows, key) {
    const seen = new Set(), out = [];
    let dropped = 0;
    for (const r of rows) {
      const k = r[key];
      if (k != null && seen.has(k)) { dropped++; continue; }
      if (k != null) seen.add(k);
      out.push(r);
    }
    return { rows: out, dropped };
  }
  const num = (v) => (v == null || v === "" || isNaN(+v) ? 0 : +v);
  const eod = (d) => (d.length > 10 ? d : d + " 23:59:59");
  const day = (ts) => (ts ? String(ts).slice(0, 10) : null);
  function addDays(d, n) {
    const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n);
    return t.toISOString().slice(0, 10);
  }
  function daysBetween(a, b) { return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5); }
  function weekStart(d) { const t = new Date(d + "T00:00:00Z"); const w = (t.getUTCDay() + 6) % 7; t.setUTCDate(t.getUTCDate() - w); return t.toISOString().slice(0, 10); }
  const ratio = (a, b) => (b ? a / b : null);
  const r1 = (x, d = 1) => (x == null || !isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);

  const KEYS = { campaigns: "campaign_id", daily: "activity_id", people: "person_id", interactions: "interaction_id",
    registrations: "registration_id", reg_history: "history_id", checkins: "event_id", targets: null, event: null };

  /* Build the cleaned dataset from raw tables + user edits. */
  function build(raw, edits) {
    edits = edits || {};
    const log = {};
    const T = {};
    for (const name of Object.keys(KEYS)) {
      const src = (edits.tables && edits.tables[name]) || raw[name];
      let rows = toObjects(src);
      if (KEYS[name]) { const d = dedup(rows, KEYS[name]); rows = d.rows; log[name] = { raw: src.rows.length, kept: rows.length, dropped: d.dropped }; }
      T[name] = rows;
    }
    // --- edits: campaigns (overrides + new), daily (edit/delete/add), targets (new versions)
    const cOver = edits.campaigns || {};
    T.campaigns = T.campaigns.map((c) => Object.assign({ status: "active", planned_budget_inr: null, notes: "" }, c, cOver[c.campaign_id] || {}));
    for (const [id, c] of Object.entries(cOver)) if (c && c._new && !T.campaigns.find((x) => x.campaign_id === id)) T.campaigns.push(Object.assign({ campaign_id: id, status: "active" }, c));
    const dEdit = edits.daily || {};
    T.daily = T.daily.filter((r) => !(dEdit[r.activity_id] && dEdit[r.activity_id]._deleted))
      .map((r) => (dEdit[r.activity_id] ? Object.assign({}, r, dEdit[r.activity_id], { _edited: true }) : r));
    for (const [id, r] of Object.entries(dEdit)) if (r && r._new && !r._deleted) T.daily.push(Object.assign({ activity_id: id, platform: "manual entry" }, r));
    if (edits.targets && edits.targets.length) T.targets = T.targets.concat(edits.targets);
    T.targets.sort((a, b) => (a.effective_at < b.effective_at ? -1 : 1));
    for (const r of T.daily) for (const k of ["impressions", "clicks", "reported_reach", "landing_page_sessions", "registration_starts", "marketing_spend_inr"]) r[k] = num(r[k]);

    // --- indexes
    const people = new Map(T.people.map((p) => [p.person_id, p]));
    const ext = (pid) => { const p = people.get(pid); return p && p.person_type === "external"; };
    const hist = new Map();
    for (const h of T.reg_history) { if (!hist.has(h.registration_id)) hist.set(h.registration_id, []); hist.get(h.registration_id).push(h); }
    for (const a of hist.values()) a.sort((x, y) => (x.effective_at < y.effective_at ? -1 : x.effective_at > y.effective_at ? 1 : 0));
    const ev = T.event[0];
    const campaignById = new Map(T.campaigns.map((c) => [c.campaign_id, c]));
    return { T, log, people, ext, hist, event: ev, campaignById,
      range: { start: ev.history_start, end: ev.history_end, eventStart: day(ev.event_starts_at), eventEnd: day(ev.event_ends_at) } };
  }

  function statusAt(ds, regId, t) {
    const a = ds.hist.get(regId); if (!a) return null;
    let s = null; for (const h of a) { if (h.effective_at <= t) s = h.status; else break; }
    return s;
  }
  function targetsAt(ds, asOf) {
    const t = eod(asOf); let cur = null;
    for (const x of ds.T.targets) if (x.effective_at <= t) cur = x;
    return cur;
  }

  /* Core per-person facts as of a snapshot. */
  function snapshot(ds, asOf) {
    const t = eod(asOf);
    const identified = new Set(), byCampIdent = {};
    for (const p of ds.T.people) if (p.person_type === "external" && p.first_seen_at <= t) {
      identified.add(p.person_id);
      const c = p.first_campaign_id || "_none"; byCampIdent[c] = (byCampIdent[c] || 0) + 1;
    }
    const regs = []; const regPeople = new Set();
    for (const r of ds.T.registrations) if (r.registered_at <= t && ds.ext(r.person_id)) {
      const st = statusAt(ds, r.registration_id, t);
      regs.push({ reg: r, status: st }); regPeople.add(r.person_id);
    }
    const visitors = new Map(); // person -> first verified admission
    const vday = {};
    for (const c of ds.T.checkins) if (c.occurred_at <= t && c.result === "admitted" && c.verification === "verified" && ds.ext(c.person_id)) {
      if (!visitors.has(c.person_id) || c.occurred_at < visitors.get(c.person_id)) visitors.set(c.person_id, c.occurred_at);
      const d = day(c.occurred_at); (vday[d] = vday[d] || new Set()).add(c.person_id);
    }
    return { t, identified, byCampIdent, regs, regPeople, visitors, vday };
  }

  function spendBy(ds, asOf, startDate) {
    const by = {}; let total = 0;
    for (const r of ds.T.daily) if (r.activity_date <= asOf && (!startDate || r.activity_date >= startDate)) {
      const b = (by[r.campaign_id] = by[r.campaign_id] || { spend: 0, impressions: 0, clicks: 0, reach_sum: 0, sessions: 0, registration_starts: 0, days: 0 });
      b.spend += r.marketing_spend_inr; b.impressions += r.impressions; b.clicks += r.clicks; b.reach_sum += r.reported_reach;
      b.sessions += r.landing_page_sessions; b.registration_starts += r.registration_starts; b.days++;
      total += r.marketing_spend_inr;
    }
    return { by, total };
  }

  function phase(ds, asOf) {
    if (asOf < ds.range.eventStart) return "pre-event";
    if (asOf <= ds.range.eventEnd) return "during event";
    return "post-event";
  }

  const DEFAULT_ASSUMPTIONS = { show_rate_confirmed: 0.75, walkins: 0, scale_cpv: 150, stop_cpv: 250, min_spend_for_flag: 5000 };

  function overview(ds, asOf, A) {
    A = Object.assign({}, DEFAULT_ASSUMPTIONS, A || {});
    const s = snapshot(ds, asOf), sp = spendBy(ds, asOf), tg = targetsAt(ds, asOf);
    const st = { interested: 0, confirmed: 0, waitlisted: 0, cancelled: 0, none: 0 };
    for (const x of s.regs) st[x.status || "none"]++;
    const ph = phase(ds, asOf);
    let walkinVisitors = 0;
    for (const pid of s.visitors.keys()) { const p = ds.people.get(pid); if (p.first_touch_source === "walk_in") walkinVisitors++; }
    // pace: registrations in the last 14 days (no future data)
    const from = addDays(asOf, -13); let last14 = 0;
    for (const x of s.regs) if (day(x.reg.registered_at) >= from) last14++;
    const daysLeft = Math.max(0, daysBetween(asOf, ds.range.eventStart));
    let projection;
    if (ph === "pre-event") {
      const runRate = last14 / 14, projRegs = s.regs.length + runRate * daysLeft;
      const confShare = ratio(st.confirmed, s.regs.length) || 0;
      projection = { basis: "assumption", run_rate_regs_per_day: r1(runRate, 1), projected_registrations: Math.round(projRegs),
        projected_visitors: Math.round(projRegs * confShare * A.show_rate_confirmed + A.walkins),
        method: `registrations + ${r1(runRate, 1)}/day × ${daysLeft} days left; × confirmed share ${r1(confShare * 100)}% × ASSUMED show rate ${Math.round(A.show_rate_confirmed * 100)}% + ASSUMED walk-ins ${A.walkins}` };
    } else {
      projection = { basis: "actual", projected_visitors: s.visitors.size, method: "event has started: verified admissions so far" };
    }
    return {
      as_of: asOf, snapshot_end: s.t, phase: ph, days_to_event: daysLeft,
      targets: tg ? { version: tg.target_version, effective_at: tg.effective_at, identified_goal: tg.identified_external_people_goal,
        registration_goal: tg.registration_goal, visitors_goal: tg.unique_external_visitors_goal, budget_inr: tg.marketing_budget_inr } : null,
      identified_external_people: s.identified.size,
      registered_external_people: s.regPeople.size,
      status_counts: st,
      verified_external_visitors: s.visitors.size,
      walkin_visitors: walkinVisitors,
      visitors_by_day: Object.fromEntries(Object.entries(s.vday).sort().map(([d, set]) => [d, set.size])),
      net_spend_inr: sp.total,
      budget_used_pct: tg ? r1((100 * sp.total) / tg.marketing_budget_inr) : null,
      cost_per_registration: r1(ratio(sp.total, s.regPeople.size), 0),
      cost_per_visitor: s.visitors.size ? r1(sp.total / s.visitors.size, 0) : null,
      registrations_last_14_days: last14,
      progress_pct: tg ? { identified: r1((100 * s.identified.size) / tg.identified_external_people_goal), registrations: r1((100 * s.regPeople.size) / tg.registration_goal),
        visitors: r1((100 * s.visitors.size) / tg.unique_external_visitors_goal) } : null,
      projection,
    };
  }

  function campaignMetrics(ds, asOf, A) {
    A = Object.assign({}, DEFAULT_ASSUMPTIONS, A || {});
    const s = snapshot(ds, asOf), sp = spendBy(ds, asOf), ph = phase(ds, asOf);
    const out = [];
    const regBy = {}, stBy = {}, visBy = {};
    for (const x of s.regs) {
      const c = x.reg.campaign_id || "_none"; regBy[c] = (regBy[c] || 0) + 1;
      const o = (stBy[c] = stBy[c] || { interested: 0, confirmed: 0, waitlisted: 0, cancelled: 0 }); if (x.status) o[x.status]++;
    }
    for (const pid of s.visitors.keys()) { const c = ds.people.get(pid).first_campaign_id || "_none"; visBy[c] = (visBy[c] || 0) + 1; }
    const optBy = {}, engBy = {};
    for (const i of ds.T.interactions) if (i.occurred_at <= s.t && ds.ext(i.person_id)) {
      const c = i.campaign_id || "_none";
      const e = (engBy[c] = engBy[c] || {}); e[i.event_type] = (e[i.event_type] || 0) + 1;
    }
    const camps = ds.T.campaigns.map((c) => c.campaign_id).concat(["_none"]);
    for (const id of camps) {
      const c = ds.campaignById.get(id) || { campaign_id: "_none", campaign_name: "Unattributed (walk-ins)", channel: "none", owner_name: "—", status: "n/a" };
      const b = sp.by[id] || { spend: 0, impressions: 0, clicks: 0, sessions: 0, registration_starts: 0, reach_sum: 0, days: 0 };
      const ident = s.byCampIdent[id] || 0, reg = regBy[id] || 0, sts = stBy[id] || { interested: 0, confirmed: 0, waitlisted: 0, cancelled: 0 }, vis = visBy[id] || 0;
      if (id === "_none" && !ident && !vis) continue;
      const predictedVisitors = ph === "pre-event" ? sts.confirmed * A.show_rate_confirmed : vis;
      const cpv = predictedVisitors && id !== "_none" ? b.spend / predictedVisitors : null;
      let flag = "n/a", flagReason = "";
      if (id !== "_none") {
        if (b.spend < A.min_spend_for_flag || reg < 20) { flag = "insufficient data"; flagReason = `spend ₹${b.spend}, ${reg} registrations`; }
        else if (cpv <= A.scale_cpv) { flag = "scale"; flagReason = `${ph === "pre-event" ? "predicted" : "actual"} ₹/visitor ${Math.round(cpv)} ≤ ${A.scale_cpv}`; }
        else if (cpv >= A.stop_cpv) { flag = "stop"; flagReason = `${ph === "pre-event" ? "predicted" : "actual"} ₹/visitor ${Math.round(cpv)} ≥ ${A.stop_cpv}`; }
        else { flag = "change"; flagReason = `₹/visitor ${Math.round(cpv)} between ${A.scale_cpv} and ${A.stop_cpv}`; }
      }
      out.push({
        campaign_id: id, campaign_name: c.campaign_name, channel: c.channel, owner: c.owner_name, status: c.status,
        planned_budget_inr: c.planned_budget_inr || null,
        net_spend_inr: b.spend, impressions: b.impressions, clicks: b.clicks, landing_page_sessions: b.sessions, registration_starts_anonymous: b.registration_starts,
        identified_people: ident, registered_people: reg, status_counts: sts, verified_visitors: vis,
        ctr_pct: r1(100 * ratio(b.clicks, b.impressions), 2),
        session_to_identified_pct: r1(100 * ratio(ident, b.sessions)),
        identified_to_registered_pct: r1(100 * ratio(reg, ident)),
        cancel_rate_pct: r1(100 * ratio(sts.cancelled, reg)),
        registered_to_visited_pct: ph === "pre-event" || id === "_none" ? null : r1(100 * ratio(vis, reg)),
        cost_per_identified: r1(ratio(b.spend, ident), 0), cost_per_registration: r1(ratio(b.spend, reg), 0),
        cost_per_visitor: r1(cpv, 0), cost_per_visitor_basis: ph === "pre-event" ? "predicted (confirmed × assumed show rate)" : "actual",
        engagement: engBy[id] || {},
        flag, flag_reason: flagReason,
      });
    }
    // bottleneck: weakest stage vs portfolio average
    const real = out.filter((r) => r.campaign_id !== "_none");
    const tot = (k) => real.reduce((a, r) => a + (r[k] || 0), 0);
    const avg = {
      ctr_pct: 100 * ratio(tot("clicks"), tot("impressions")),
      session_to_identified_pct: 100 * ratio(tot("identified_people"), tot("landing_page_sessions")),
      identified_to_registered_pct: 100 * ratio(tot("registered_people"), tot("identified_people")),
      registered_to_visited_pct: ph === "pre-event" ? null : 100 * ratio(tot("verified_visitors"), tot("registered_people")),
    };
    for (const r of real) {
      let worst = null, wv = Infinity;
      for (const k of Object.keys(avg)) if (avg[k] && r[k] != null) { const rel = r[k] / avg[k]; if (rel < wv) { wv = rel; worst = k; } }
      r.bottleneck = worst ? { stage: worst, vs_portfolio: r1(wv * 100, 0) + "% of average" } : null;
    }
    return { as_of: asOf, phase: ph, portfolio_average: Object.fromEntries(Object.entries(avg).map(([k, v]) => [k, r1(v)])), campaigns: out };
  }

  const TS_METRICS = ["spend", "impressions", "clicks", "landing_page_sessions", "registration_starts", "identified", "registrations", "cancellations", "visitors"];
  function timeseries(ds, metric, o) {
    o = o || {};
    const start = o.start || ds.range.start, end = o.end || ds.range.end, cid = o.campaign_id || null, gran = o.granularity || "week";
    if (!TS_METRICS.includes(metric)) throw new Error("unknown metric " + metric + "; use one of " + TS_METRICS.join(", "));
    const acc = {};
    const add = (d, v) => { if (!d || d < start || d > end) return; const k = gran === "week" ? weekStart(d) : d; acc[k] = (acc[k] || 0) + v; };
    const tEnd = eod(end);
    if (["spend", "impressions", "clicks", "landing_page_sessions", "registration_starts"].includes(metric)) {
      const f = metric === "spend" ? "marketing_spend_inr" : metric;
      for (const r of ds.T.daily) if (!cid || r.campaign_id === cid) add(r.activity_date, r[f]);
    } else if (metric === "identified") {
      for (const p of ds.T.people) if (p.person_type === "external" && (!cid || p.first_campaign_id === cid)) add(day(p.first_seen_at), 1);
    } else if (metric === "registrations") {
      for (const r of ds.T.registrations) if (ds.ext(r.person_id) && (!cid || r.campaign_id === cid)) add(day(r.registered_at), 1);
    } else if (metric === "cancellations") {
      const regC = new Map(ds.T.registrations.map((r) => [r.registration_id, r]));
      for (const [rid, a] of ds.hist) { const r = regC.get(rid); if (!r || !ds.ext(r.person_id) || (cid && r.campaign_id !== cid)) continue;
        let prev = null; for (const h of a) { if (h.effective_at > tEnd) break; if (h.status === "cancelled" && prev !== "cancelled") add(day(h.effective_at), 1); prev = h.status; } }
    } else if (metric === "visitors") {
      const seen = {};
      for (const c of ds.T.checkins) if (c.result === "admitted" && c.verification === "verified" && ds.ext(c.person_id)) {
        const p = ds.people.get(c.person_id); if (cid && p.first_campaign_id !== cid) continue;
        const d = day(c.occurred_at), k = d + "|" + c.person_id; if (seen[k]) continue; seen[k] = 1; add(d, 1);
      }
    }
    const series = Object.entries(acc).sort().map(([period, value]) => ({ period, value }));
    return { metric, campaign_id: cid, granularity: gran, start, end, note: metric === "visitors" ? "distinct visitors per day; a person attending both days counts on each day" : undefined,
      total: series.reduce((a, x) => a + x.value, 0), series };
  }

  function registrationDetail(ds, asOf, cid) {
    const s = snapshot(ds, asOf), ph = phase(ds, asOf);
    const out = { as_of: asOf, phase: ph, campaign_id: cid || "all", by_status: {}, by_lead_time: {} };
    const ev = ds.range.eventStart;
    for (const x of s.regs) {
      if (cid && x.reg.campaign_id !== cid) continue;
      const st = x.status || "none";
      const att = s.visitors.has(x.reg.person_id);
      const b = (out.by_status[st] = out.by_status[st] || { registrations: 0, visited: 0 }); b.registrations++; if (att) b.visited++;
      const lead = daysBetween(day(x.reg.registered_at), ev);
      const k = lead < 7 ? "<7 days before event" : lead < 21 ? "7-20 days" : lead < 42 ? "21-41 days" : "42+ days";
      const c = (out.by_lead_time[k] = out.by_lead_time[k] || { registrations: 0, visited: 0 }); c.registrations++; if (att) c.visited++;
    }
    for (const g of [out.by_status, out.by_lead_time]) for (const v of Object.values(g)) v.show_rate_pct = ph === "pre-event" ? null : r1((100 * v.visited) / v.registrations);
    if (ph === "pre-event") out.note = "Event has not happened at this snapshot, so visits and show rates are not available.";
    return out;
  }

  function engagementDetail(ds, asOf, cid) {
    const s = snapshot(ds, asOf), ph = phase(ds, asOf);
    const per = new Map();
    for (const i of ds.T.interactions) if (i.occurred_at <= s.t && ds.ext(i.person_id) && (!cid || i.campaign_id === cid)) {
      if (!per.has(i.person_id)) per.set(i.person_id, new Set()); per.get(i.person_id).add(i.event_type);
    }
    const counts = {};
    for (const i of ds.T.interactions) if (i.occurred_at <= s.t && ds.ext(i.person_id) && (!cid || i.campaign_id === cid)) counts[i.event_type] = (counts[i.event_type] || 0) + 1;
    const regd = new Set(s.regs.filter((x) => !cid || x.reg.campaign_id === cid).map((x) => x.reg.person_id));
    const types = Object.keys(counts);
    const showByAction = {};
    if (ph !== "pre-event") for (const t of types) {
      let a = 0, av = 0, n = 0, nv = 0;
      for (const pid of regd) { const has = per.get(pid) && per.get(pid).has(t); const v = s.visitors.has(pid); if (has) { a++; if (v) av++; } else { n++; if (v) nv++; } }
      showByAction[t] = { registrants_with_action: a, show_rate_with_pct: r1((100 * av) / a), show_rate_without_pct: r1((100 * nv) / n) };
    }
    return { as_of: asOf, campaign_id: cid || "all", interaction_counts: counts, people_with_any_interaction: per.size,
      show_rate_by_action: ph === "pre-event" ? "not available before the event" : showByAction,
      caveat: "Correlation only: people who engage may already be more likely to attend. Not proof that the action causes attendance." };
  }

  function checkinDetail(ds, asOf) {
    const t = eod(asOf); const g = {}; let rows = 0;
    const ppl = new Map();
    for (const c of ds.T.checkins) if (c.occurred_at <= t) {
      rows++; const p = ds.people.get(c.person_id); const type = p ? p.person_type : "unknown";
      const k = `${type}|${c.result}|${c.verification}`; g[k] = (g[k] || 0) + 1;
      if (type === "external" && c.result === "admitted" && c.verification === "verified") { if (!ppl.has(c.person_id)) ppl.set(c.person_id, new Set()); ppl.get(c.person_id).add(day(c.occurred_at)); }
    }
    let both = 0, src = {}; for (const s of ppl.values()) if (s.size > 1) both++;
    for (const c of ds.T.checkins) if (c.occurred_at <= t) src[c.source] = (src[c.source] || 0) + 1;
    return { as_of: asOf, checkin_rows_after_dedup: rows, by_type_result_verification: g, by_source: src,
      verified_external_visitors: ppl.size, visitors_attending_both_days: both, import_copies_removed: ds.log.checkins.dropped,
      rule: "Only admitted + verified check-ins of external people count; repeat admissions of one person count once." };
  }

  /* 2026 allocation model: regs(s) = R0 (s/S0)^beta, visitors = regs × (show + lift). */
  function scenario(ds, p) {
    p = p || {};
    const beta = p.beta == null ? 0.6 : +p.beta;
    const cm = campaignMetrics(ds, ds.range.end);
    const rows = []; let vis = 0, spend = 0;
    for (const c of cm.campaigns) {
      if (c.campaign_id === "_none") continue;
      const S0 = c.net_spend_inr, R0 = c.registered_people, show0 = R0 ? c.verified_visitors / R0 : 0;
      const S = p.budget && p.budget[c.campaign_id] != null ? +p.budget[c.campaign_id] : S0;
      const lift = (p.show_lift && (p.show_lift[c.campaign_id] != null ? p.show_lift[c.campaign_id] : p.show_lift.all)) || 0;
      const regs = S0 > 0 ? R0 * Math.pow(Math.max(S, 0) / S0, beta) : R0;
      const show = Math.min(show0 + lift, 0.95);
      const v = regs * show;
      rows.push({ campaign_id: c.campaign_id, campaign_name: c.campaign_name, spend_2025: S0, spend_plan: S, scale_vs_2025: r1(S0 ? S / S0 : null, 2),
        visitors_2025: c.verified_visitors, show_rate_2025_pct: r1(show0 * 100), show_rate_plan_pct: r1(show * 100), registrations_plan: Math.round(regs), visitors_plan: Math.round(v),
        warning: S0 && S / S0 > 2.5 ? "spend > 2.5× 2025: outside the range the curve was calibrated on" : undefined });
      vis += v; spend += S;
    }
    const walk = p.walkins == null ? 125 : +p.walkins, fixed = p.fixed_programmes || [];
    let fixedV = 0, fixedCost = 0; for (const f of fixed) { fixedV += +f.visitors || 0; fixedCost += +f.cost || 0; }
    const total = vis + walk + fixedV;
    return { assumptions: { beta, show_lift: p.show_lift || {}, walkins: walk, fixed_programmes: fixed,
      basis: "2025 actual registrations, spend and show rate per channel; beta (diminishing returns), lift and programmes are assumptions" },
      channels: rows, channel_spend: spend, total_spend: spend + fixedCost, total_visitors: Math.round(total),
      cost_per_visitor: r1((spend + fixedCost) / total, 0) };
  }

  const api = { build, overview, campaignMetrics, timeseries, registrationDetail, engagementDetail, checkinDetail, scenario,
    targetsAt, phase, snapshot, DEFAULT_ASSUMPTIONS, TS_METRICS, addDays, weekStart, eod };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Engine = api;
})(typeof window !== "undefined" ? window : globalThis);
