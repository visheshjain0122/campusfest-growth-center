/* CampusFest Growth Center — UI, persistence and actions. Exposes window.GC for the AI analyst. */
{
const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n, d = 0) => (n == null || !isFinite(n) ? "—" : Number(n).toLocaleString("en-IN", { maximumFractionDigits: d, minimumFractionDigits: d }));
const inr = (n) => (n == null || !isFinite(n) ? "—" : (n < 0 ? "−₹" : "₹") + fmt(Math.abs(n)));
const pct = (n, d = 0) => (n == null || !isFinite(n) ? "—" : fmt(n, d) + "%");
const uid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const toast = (m) => { const t = $("#toast"); t.textContent = m; t.style.display = "block"; clearTimeout(toast.h); toast.h = setTimeout(() => (t.style.display = "none"), 2600); };
const prettyDate = (d) => new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

const S = { raw: null, edits: { campaigns: {}, daily: {}, targets: [] }, assumptions: {}, tasks: [], log: [], tables: null,
  ds: null, asOf: null, tab: "overview", sel: null, actCamp: "C01", plan: null, store: null };

/* ---------------- persistence: shared db when the page runs on claude.ai, else localStorage ---------------- */
function localStore() {
  const K = "cfgc:";
  const get = (k, d) => { try { const v = localStorage.getItem(K + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
  const put = (k, v) => { try { localStorage.setItem(K + k, JSON.stringify(v)); return true; } catch (e) { return false; } };
  return { mode: "this browser (localStorage)", local: true,
    async load() { return { edits: get("edits", null), assumptions: get("assumptions", null), tasks: get("tasks", []), log: get("log", []) }; },
    async saveEdits(e) { put("edits", e); }, async saveAssumptions(a) { put("assumptions", a); },
    async saveTask(t) { const all = get("tasks", []).filter((x) => x.id !== t.id); all.push(t); put("tasks", all); },
    async deleteTask(id) { put("tasks", get("tasks", []).filter((x) => x.id !== id)); },
    async saveLog(l) { put("log", l); }, subscribe() {} };
}
function dbStore(db) {
  const q = {}; // one write at a time per doc
  const write = (path, data) => { q[path] = (q[path] || Promise.resolve()).then(() => db.doc(path).set(data)).catch((e) => { if (e && e.code === "invalid_argument") fallBackToLocal(); else toast("Save failed: " + (e && e.code)); }); return q[path]; };
  return { mode: "the shared database (claude.ai)",
    async load() {
      const [e, a, l, t] = await Promise.all([db.doc("app/edits").get(), db.doc("app/assumptions").get(), db.doc("app/log").get(), db.collection("tasks").get()]);
      return { edits: e.exists ? e.data() : null, assumptions: a.exists ? a.data() : null, log: l.exists ? l.data().entries || [] : [], tasks: t.docs.map((d) => d.data()) };
    },
    saveEdits(e) { return write("app/edits", JSON.parse(JSON.stringify(e))); },
    saveAssumptions(a) { return write("app/assumptions", a); },
    saveTask(t) { return write("tasks/" + t.id, JSON.parse(JSON.stringify(t))); },
    deleteTask(id) { return db.doc("tasks/" + id).delete(); },
    saveLog(l) { return write("app/log", { entries: l.slice(-150) }); },
    subscribe(on) {
      db.collection("tasks").onSnapshot((s) => on("tasks", s.docs.map((d) => d.data())), () => {});
      db.doc("app/edits").onSnapshot((s) => { if (s.exists && !s.metadata.hasPendingWrites) on("edits", s.data()); }, () => {});
    } };
}

function fallBackToLocal() {
  if (S.store.local) return;
  S.store = localStore(); S.store.mode = "this browser (no write access to the shared copy)";
  S.store.saveEdits(S.edits); S.store.saveAssumptions(S.assumptions); S.store.saveLog(S.log); for (const t of S.tasks) S.store.saveTask(t);
  toast("You can view the shared copy but not change it: your changes are saved in this browser"); render();
}
function logChange(what) { S.log.push({ at: new Date().toISOString(), what }); S.store.saveLog(S.log); }
function rebuild() { S.ds = Engine.build(S.tables ? Object.assign({}, S.raw, S.tables) : S.raw, S.edits); }
const A = () => Object.assign({}, Engine.DEFAULT_ASSUMPTIONS, S.assumptions);

/* ---------------- actions (used by UI and, after confirmation, by the AI) ---------------- */
const actions = {
  async addTask(t) {
    const task = Object.assign({ id: uid("T"), status: "todo", priority: "medium", created_at: new Date().toISOString(), source: "manual" }, t);
    S.tasks.push(task); await S.store.saveTask(task); logChange(`Task created: "${task.title}"${task.source === "ai" ? " (from AI, confirmed)" : ""}`); render(); return task;
  },
  async updateTask(id, patch) {
    const t = S.tasks.find((x) => x.id === id); if (!t) throw new Error("no task " + id);
    Object.assign(t, patch, { updated_at: new Date().toISOString() }); await S.store.saveTask(t);
    logChange(`Task "${t.title}" updated: ${Object.entries(patch).map(([k, v]) => k + "=" + v).join(", ")}`); render(); return t;
  },
  async deleteTask(id) { const t = S.tasks.find((x) => x.id === id); S.tasks = S.tasks.filter((x) => x.id !== id); await S.store.deleteTask(id); logChange(`Task deleted: "${t && t.title}"`); render(); },
  async updateCampaign(id, patch) {
    S.edits.campaigns[id] = Object.assign({}, S.edits.campaigns[id] || {}, patch); rebuild(); await S.store.saveEdits(S.edits);
    logChange(`Campaign ${id} updated: ${Object.entries(patch).map(([k, v]) => k + "=" + v).join(", ")}`); render();
  },
  async upsertDaily(id, row) {
    const isNew = !id; id = id || uid("MAN-");
    S.edits.daily[id] = Object.assign({}, S.edits.daily[id] || {}, row, isNew ? { _new: true } : {}); rebuild(); await S.store.saveEdits(S.edits);
    logChange(`${isNew ? "Activity added" : "Activity edited"}: ${row.campaign_id || ""} ${row.activity_date || id} (spend ₹${row.marketing_spend_inr != null ? row.marketing_spend_inr : "unchanged"})`); render(); return id;
  },
  async deleteDaily(id) { S.edits.daily[id] = Object.assign({}, S.edits.daily[id] || {}, { _deleted: true }); rebuild(); await S.store.saveEdits(S.edits); logChange(`Activity row ${id} removed`); render(); },
  async addTargets(t) { S.edits.targets.push(t); rebuild(); await S.store.saveEdits(S.edits); logChange(`New target version "${t.target_version}" from ${t.effective_at}`); render(); },
  async setAssumptions(a) { S.assumptions = Object.assign({}, S.assumptions, a); await S.store.saveAssumptions(S.assumptions); logChange("Assumptions changed: " + JSON.stringify(a)); render(); },
  async resetEdits() { S.edits = { campaigns: {}, daily: {}, targets: [] }; S.tables = null; rebuild(); await S.store.saveEdits(S.edits); logChange("All data edits reset to original source data"); render(); },
};

/* ---------------- charts ---------------- */
const observers = [];
function lineChart(el, series, opts) {
  const draw = () => {
    const W = el.clientWidth, H = el.clientHeight; if (!W || !H) return;
    const pad = { l: W < 520 ? 40 : 56, r: 12, t: 12, b: 28 };
    const xs = opts.dates, n = xs.length; const x = (i) => pad.l + (i / Math.max(n - 1, 1)) * (W - pad.l - pad.r);
    const maxY = Math.max(1, ...series.flatMap((s) => s.values.filter((v) => v != null))) * 1.08;
    const y = (v) => H - pad.b - (v / maxY) * (H - pad.t - pad.b);
    let g = "";
    const ticks = 4;
    for (let i = 0; i <= ticks; i++) { const v = (maxY / ticks) * i; g += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${pad.l - 6}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="var(--soft)">${fmt(v)}</text>`; }
    const step = Math.ceil(n / (W < 520 ? 4 : 8));
    for (let i = 0; i < n; i += step) g += `<text x="${x(i)}" y="${H - 8}" text-anchor="middle" font-size="11" fill="var(--soft)">${esc(prettyDate(xs[i]).slice(0, 6))}</text>`;
    for (const s of series) {
      let d = "", started = false;
      s.values.forEach((v, i) => { if (v == null) return; d += (started ? "L" : "M") + x(i).toFixed(1) + " " + y(v).toFixed(1); started = true; });
      g += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.w || 2.5}" ${s.dash ? 'stroke-dasharray="6 5"' : ""}/>`;
    }
    if (opts.marker != null && opts.marker >= 0) g += `<line x1="${x(opts.marker)}" x2="${x(opts.marker)}" y1="${pad.t}" y2="${H - pad.b}" stroke="var(--hot)" stroke-width="2"/><text x="${Math.min(x(opts.marker) + 4, W - 60)}" y="${pad.t + 12}" font-size="11" fill="var(--hotink)">as of</text>`;
    if (opts.event != null) g += `<rect x="${x(opts.event[0])}" y="${pad.t}" width="${Math.max(3, x(opts.event[1]) - x(opts.event[0]))}" height="${H - pad.t - pad.b}" fill="var(--hot)" opacity=".12"/><text x="${x(opts.event[0]) - 4}" y="${pad.t + 26}" text-anchor="end" font-size="11" fill="var(--soft)">event</text>`;
    el.querySelector("svg").innerHTML = g;
  };
  const ro = new ResizeObserver(draw); ro.observe(el); observers.push(ro); draw();
}
function bars(rows, max, fmtv) { return rows.map((r) => `<div class="frow"><span>${esc(r.label)}</span><div class="b"><i style="width:${max ? Math.max(0, Math.min(100, (100 * r.value) / max)) : 0}%;${r.color ? "background:" + r.color : ""}"></i></div><span class="n">${(fmtv || fmt)(r.value)}</span></div>`).join(""); }

/* ---------------- views ---------------- */
function viewOverview() {
  const ds = S.ds, a = A(), o = Engine.overview(ds, S.asOf, a), prevD = Engine.addDays(S.asOf, -7);
  const p = prevD >= ds.range.start ? Engine.overview(ds, prevD, a) : null;
  const cm = Engine.campaignMetrics(ds, S.asOf, a), tg = o.targets || {};
  const delta = (k) => (p ? `<span class="s">+${fmt(o[k] - p[k])} in 7 days</span>` : "");
  const meter = (v, g) => `<div class="meter"><i style="width:${g ? Math.min(100, (100 * v) / g) : 0}%"></i></div>`;
  const pre = o.phase === "pre-event";
  const visV = pre ? o.projection.projected_visitors : o.verified_external_visitors;
  const finding = pre
    ? `${prettyDate(S.asOf)}: ${fmt(o.registered_external_people)} registered, ${pct(o.progress_pct && o.progress_pct.registrations)} of goal, ${o.days_to_event} days out`
    : `${prettyDate(S.asOf)}: ${fmt(o.verified_external_visitors)} verified visitors, ${pct(o.progress_pct && o.progress_pct.visitors)} of the ${fmt(tg.visitors_goal)} goal`;
  const stops = cm.campaigns.filter((c) => c.flag === "stop"), scales = cm.campaigns.filter((c) => c.flag === "scale"), changes = cm.campaigns.filter((c) => c.flag === "change");
  const attention = [];
  for (const c of stops) attention.push({ c, txt: `<b>${esc(c.campaign_name)}</b>: stop or cut. ${esc(c.flag_reason)}; ${c.cancel_rate_pct != null ? pct(c.cancel_rate_pct, 1) + " of its registrations cancelled" : ""}.` });
  for (const c of changes) attention.push({ c, txt: `<b>${esc(c.campaign_name)}</b>: change. ${esc(c.flag_reason)}; weakest stage ${esc(c.bottleneck ? c.bottleneck.stage.replace(/_/g, " ") : "n/a")}.` });
  if (scales.length) attention.push({ c: scales[0], txt: `<b>Scale candidates</b>: ${scales.map((c) => esc(c.campaign_name) + " (" + inr(c.cost_per_visitor) + "/visitor)").join(", ")}.` });
  return `
  <section class="finding"><h1>${esc(finding)}</h1>
  <p>${pre ? `Projected visitors: <b>${fmt(o.projection.projected_visitors)}</b> vs goal ${fmt(tg.visitors_goal)} (an estimate built on an assumed show rate — see method below). ` : ""}Net spend ${inr(o.net_spend_inr)} of ${inr(tg.budget_inr)} budget (${pct(o.budget_used_pct)}). Targets in force: ${esc(tg.version || "none")}.</p></section>
  <div class="kpis">
    <div class="kpi"><div class="l">Identified external people</div><div class="v">${fmt(o.identified_external_people)}</div><div class="s">goal ${fmt(tg.identified_goal)} · ${pct(o.progress_pct && o.progress_pct.identified)}</div>${meter(o.identified_external_people, tg.identified_goal)}${delta("identified_external_people")}</div>
    <div class="kpi"><div class="l">Registered people</div><div class="v">${fmt(o.registered_external_people)}</div><div class="s">goal ${fmt(tg.registration_goal)} · ${pct(o.progress_pct && o.progress_pct.registrations)}</div>${meter(o.registered_external_people, tg.registration_goal)}${delta("registered_external_people")}</div>
    <div class="kpi"><div class="l">Confirmed now</div><div class="v">${fmt(o.status_counts.confirmed)}</div><div class="s">${fmt(o.status_counts.cancelled)} cancelled · ${fmt(o.status_counts.waitlisted)} waitlisted · ${fmt(o.status_counts.interested)} interested</div></div>
    <div class="kpi"><div class="l">${pre ? "Projected visitors (estimate)" : "Verified visitors"}</div><div class="v">${fmt(visV)}</div><div class="s">goal ${fmt(tg.visitors_goal)} · ${pct(tg.visitors_goal ? (100 * visV) / tg.visitors_goal : null)}${!pre ? " · " + fmt(o.walkin_visitors) + " walk-ins" : ""}</div>${meter(visV, tg.visitors_goal)}</div>
    <div class="kpi"><div class="l">Net marketing spend</div><div class="v">${inr(o.net_spend_inr)}</div><div class="s">budget ${inr(tg.budget_inr)} · ${pct(o.budget_used_pct)} · ${o.cost_per_visitor ? inr(o.cost_per_visitor) + "/visitor" : inr(o.cost_per_registration) + "/registration"}</div>${meter(o.net_spend_inr, tg.budget_inr)}</div>
  </div>
  <div class="grid2">
    <div class="card"><h3>Cumulative funnel vs goals</h3>
      <div class="fig" id="cumfig"><svg role="img" aria-label="Cumulative identified people, registrations and visitors against goals over time"></svg></div>
      <div class="legend"><span><i style="background:var(--bar2)"></i>Identified</span><span><i style="background:var(--bar)"></i>Registered</span><span><i style="background:var(--hot)"></i>Visitors (event days)</span><span><i style="background:var(--soft)"></i>Dashed: goals in force</span></div></div>
    <div class="card"><h3>Funnel as of ${esc(prettyDate(S.asOf))}</h3>
      ${bars([{ label: "Identified", value: o.identified_external_people }, { label: "Registered", value: o.registered_external_people }, { label: "Confirmed", value: o.status_counts.confirmed },
        { label: pre ? "Projected visitors" : "Verified visitors", value: visV, color: "var(--hot)" }], o.identified_external_people)}
      <p class="muted" style="margin-top:10px"><b>Projection method:</b> ${esc(o.projection.method)}.</p>
      <p class="muted">Registrations in the last 14 days: ${fmt(o.registrations_last_14_days)}${!pre ? ` · Visitors by day: ${Object.entries(o.visitors_by_day).map(([d, v]) => esc(prettyDate(d).slice(0, 6)) + " " + fmt(v)).join(", ")}` : ""}</p>
    </div>
  </div>
  <div class="card"><h3>Needs attention</h3>
    ${attention.length ? attention.map((x, i) => `<div class="att"><span class="pill ${x.c.flag === "scale" ? "scale" : x.c.flag}">${esc(x.c.flag)}</span><div class="t">${x.txt}</div><button data-mktask="${i}">Create task</button></div>`).join("") : '<p class="muted">No campaign crosses a threshold at this date.</p>'}
    <p class="muted">Flags use ${pre ? "predicted" : "actual"} ₹ per visitor: scale ≤ ${inr(a.scale_cpv)}, stop ≥ ${inr(a.stop_cpv)} (editable in Data &amp; settings).</p>
  </div>`;
}
function afterOverview() {
  const ds = S.ds, dates = []; for (let d = ds.range.start; d <= ds.range.end; d = Engine.addDays(d, 1)) dates.push(d);
  const cum = (metric) => { const ts = Engine.timeseries(ds, metric, { granularity: "day", end: S.asOf }); const m = Object.fromEntries(ts.series.map((x) => [x.period, x.value])); let c = 0; return dates.map((d) => { c += m[d] || 0; return d <= S.asOf ? c : null; }); };
  const goal = (k) => dates.map((d) => { const t = Engine.targetsAt(ds, d); return t ? t[k] : null; });
  // visitors: distinct people cumulative (from overview per event day)
  const visCum = dates.map((d) => (d <= S.asOf && d >= ds.range.eventStart ? Engine.overview(ds, d, A()).verified_external_visitors : d <= S.asOf ? 0 : null));
  lineChart($("#cumfig"), [
    { values: goal("identified_external_people_goal"), color: "var(--bar2)", dash: true, w: 1.5 },
    { values: goal("registration_goal"), color: "var(--bar)", dash: true, w: 1.5 },
    { values: goal("unique_external_visitors_goal"), color: "var(--hot)", dash: true, w: 1.5 },
    { values: cum("identified"), color: "var(--bar2)" }, { values: cum("registrations"), color: "var(--bar)" }, { values: visCum, color: "var(--hot)" },
  ], { dates, marker: dates.indexOf(S.asOf), event: [dates.indexOf(ds.range.eventStart), dates.indexOf(ds.range.eventEnd)] });
  const cm = Engine.campaignMetrics(ds, S.asOf, A());
  const list = [...cm.campaigns.filter((c) => c.flag === "stop"), ...cm.campaigns.filter((c) => c.flag === "change")];
  const sc = cm.campaigns.filter((c) => c.flag === "scale"); if (sc.length) list.push(sc[0]);
  document.querySelectorAll("[data-mktask]").forEach((b) => b.addEventListener("click", () => {
    const c = list[+b.dataset.mktask]; const verb = c.flag === "stop" ? "Cut or restructure" : c.flag === "scale" ? "Scale" : "Fix weakest stage of";
    openTaskForm({ title: `${verb} ${c.campaign_name}`, campaign_id: c.campaign_id, owner: c.owner, notes: `${c.flag_reason} (as of ${S.asOf})` });
  }));
}

function viewCampaigns() {
  const a = A(), cm = Engine.campaignMetrics(S.ds, S.asOf, a), pre = cm.phase === "pre-event";
  const rows = cm.campaigns.map((c) => `<tr class="click ${S.sel === c.campaign_id ? "sel" : ""}" data-c="${esc(c.campaign_id)}">
    <td><b>${esc(c.campaign_name)}</b><div class="muted">${esc(c.owner)} · ${esc(c.status)}</div></td>
    <td class="n">${inr(c.net_spend_inr)}${c.planned_budget_inr ? `<div class="muted">plan ${inr(c.planned_budget_inr)}</div>` : ""}</td>
    <td class="n">${fmt(c.impressions)}</td><td class="n">${pct(c.ctr_pct, 2)}</td><td class="n">${fmt(c.landing_page_sessions)}</td>
    <td class="n">${fmt(c.identified_people)}</td><td class="n">${fmt(c.registered_people)}</td><td class="n">${fmt(c.status_counts.confirmed)}</td>
    <td class="n">${pct(c.cancel_rate_pct, 1)}</td><td class="n">${pre ? "—" : fmt(c.verified_visitors)}</td><td class="n">${pct(c.registered_to_visited_pct)}</td>
    <td class="n">${inr(c.cost_per_registration)}</td><td class="n">${inr(c.cost_per_visitor)}</td>
    <td><span class="pill ${c.flag === "insufficient data" || c.flag === "n/a" ? "na" : c.flag}">${esc(c.flag)}</span></td>
    <td class="muted">${esc(!c.bottleneck ? "" : parseFloat(c.bottleneck.vs_portfolio) >= 100 ? "none below average" : c.bottleneck.stage.replace(/_pct/, "").replace(/_/g, " ") + " (" + c.bottleneck.vs_portfolio + ")")}</td></tr>`).join("");
  const sel = cm.campaigns.find((c) => c.campaign_id === S.sel);
  return `<section class="finding"><h1>Campaign performance as of ${esc(prettyDate(S.asOf))}</h1>
  <p>${pre ? "Before the event, ₹/visitor is <b>predicted</b>: spend ÷ (confirmed × assumed show rate " + Math.round(a.show_rate_confirmed * 100) + "%)." : "₹/visitor is actual: spend ÷ verified visitors whose first touch was the campaign."} Bottleneck = the funnel stage furthest below the portfolio average. Click a row for detail and edits.</p></section>
  <div class="card scroll"><table><thead><tr><th>Campaign</th><th class="n">Net spend</th><th class="n">Impr.</th><th class="n">CTR</th><th class="n">Sessions</th><th class="n">Identified</th><th class="n">Registered</th><th class="n">Confirmed</th><th class="n">Cancel</th><th class="n">Visitors</th><th class="n">Reg→visit</th><th class="n">₹/reg</th><th class="n">₹/visitor</th><th>Flag</th><th>Bottleneck</th></tr></thead><tbody>${rows}</tbody></table>
  <p class="muted">Portfolio averages: CTR ${pct(cm.portfolio_average.ctr_pct, 1)}, session→identified ${pct(cm.portfolio_average.session_to_identified_pct, 1)}, identified→registered ${pct(cm.portfolio_average.identified_to_registered_pct, 1)}${pre ? "" : ", registered→visited " + pct(cm.portfolio_average.registered_to_visited_pct, 1)}. Impressions and sessions are anonymous platform counts, not people.</p></div>
  ${sel && sel.campaign_id !== "_none" ? campaignDetail(sel) : ""}`;
}
function campaignDetail(c) {
  const ts = Engine.timeseries(S.ds, "spend", { campaign_id: c.campaign_id, end: S.asOf }), tr = Engine.timeseries(S.ds, "registrations", { campaign_id: c.campaign_id, end: S.asOf });
  const regMap = Object.fromEntries(tr.series.map((x) => [x.period, x.value]));
  const maxS = Math.max(1, ...ts.series.map((x) => x.value)), maxR = Math.max(1, ...tr.series.map((x) => x.value));
  const cc = S.ds.campaignById.get(c.campaign_id);
  const eng = Object.entries(c.engagement).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${esc(k.replace(/_/g, " "))}: <b>${fmt(v)}</b>`).join(" · ");
  return `<div class="grid2"><div class="card"><h3>${esc(c.campaign_name)}: weekly spend and registrations</h3>
    <div class="scroll"><table><thead><tr><th>Week of</th><th class="n">Net spend</th><th style="width:30%"></th><th class="n">Registrations</th><th style="width:30%"></th></tr></thead><tbody>
    ${ts.series.map((x) => `<tr><td>${esc(prettyDate(x.period))}</td><td class="n">${inr(x.value)}</td><td><div class="frow" style="grid-template-columns:1fr;margin:0"><div class="b"><i style="width:${Math.max(0, (100 * x.value) / maxS)}%"></i></div></div></td><td class="n">${fmt(regMap[x.period] || 0)}</td><td><div class="frow" style="grid-template-columns:1fr;margin:0"><div class="b"><i style="width:${(100 * (regMap[x.period] || 0)) / maxR}%;background:var(--hot)"></i></div></div></td></tr>`).join("")}</tbody></table></div>
    <p class="muted">Identified-person actions: ${eng || "none"}.</p></div>
    <div class="card"><h3>Edit campaign</h3><p class="muted">${esc(cc.objective || "")}</p>
    <form class="form" id="camp-form">
      <label>Status<select name="status">${["active", "paused", "stopped", "scaling"].map((s) => `<option ${cc.status === s ? "selected" : ""}>${s}</option>`).join("")}</select></label>
      <label>Owner<input name="owner_name" value="${esc(cc.owner_name)}"></label>
      <label>Planned budget (₹)<input name="planned_budget_inr" type="number" min="0" step="500" value="${esc(cc.planned_budget_inr || "")}"></label>
      <label style="grid-column:1/-1">Notes<input name="notes" value="${esc(cc.notes || "")}"></label>
      <button class="primary" type="submit">Save campaign</button><button type="button" id="camp-task">Create task</button>
    </form><p class="muted">Status and plan are management fields; to change spend or activity numbers use Execution › Activity log.</p></div></div>`;
}

function openTaskForm(pre) { S.tab = "execution"; S.taskDraft = pre; location.hash = "execution"; render(); setTimeout(() => { const f = $("#task-form"); if (f) { f.scrollIntoView({ behavior: "smooth", block: "center" }); f.title.focus(); } }, 50); }

function viewExecution() {
  const camps = S.ds.T.campaigns, d = S.taskDraft || {};
  const opt = (sel) => `<option value="">—</option>` + camps.map((c) => `<option value="${esc(c.campaign_id)}" ${sel === c.campaign_id ? "selected" : ""}>${esc(c.campaign_name)}</option>`).join("");
  const filt = S.taskFilter || "";
  const tasks = S.tasks.filter((t) => !filt || t.campaign_id === filt).sort((a, b) => (a.due || "9") < (b.due || "9") ? -1 : 1);
  const col = (st, label) => `<div class="col"><h3>${label} <span class="muted">${tasks.filter((t) => t.status === st).length}</span></h3>${tasks.filter((t) => t.status === st).map((t) => `
    <div class="task"><b>${esc(t.title)}</b><div class="meta">${esc((S.ds.campaignById.get(t.campaign_id) || {}).campaign_name || "No campaign")} · ${esc(t.owner || "unassigned")} · due ${esc(t.due || "—")} · ${esc(t.priority)}${t.source === "ai" ? " · from AI" : ""}</div>
    ${t.notes ? `<div class="meta">${esc(t.notes)}</div>` : ""}
    <div class="row"><select data-tstatus="${esc(t.id)}" aria-label="Status">${["todo", "doing", "done"].map((s) => `<option ${t.status === s ? "selected" : ""}>${s}</option>`).join("")}</select><button class="link" data-tdel="${esc(t.id)}">Delete</button></div></div>`).join("") || '<p class="muted">Nothing here.</p>'}</div>`;
  const rows = S.ds.T.daily.filter((r) => r.campaign_id === S.actCamp).sort((a, b) => (a.activity_date < b.activity_date ? 1 : -1));
  const ed = S.dailyDraft || {};
  return `<section class="finding"><h1>Execution: tasks, campaign activity and targets</h1><p>Every change here is saved to ${esc(S.store.mode)} and immediately updates the dashboard, flags and AI answers.</p></section>
  <div class="card"><h3>New task</h3><form class="form" id="task-form">
    <label style="grid-column:span 2">Title<input name="title" required value="${esc(d.title || "")}"></label>
    <label>Campaign<select name="campaign_id">${opt(d.campaign_id)}</select></label>
    <label>Owner<input name="owner" value="${esc(d.owner || "")}"></label>
    <label>Due<input name="due" type="date" value="${esc(d.due || "")}"></label>
    <label>Priority<select name="priority">${["high", "medium", "low"].map((p) => `<option ${(d.priority || "medium") === p ? "selected" : ""}>${p}</option>`).join("")}</select></label>
    <label style="grid-column:1/-1">Notes<input name="notes" value="${esc(d.notes || "")}"></label>
    <button class="primary" type="submit">Add task</button></form></div>
  <div style="display:flex;gap:10px;align-items:center;margin:4px 0 8px"><h2 style="margin-right:auto">Task board</h2><label style="flex-direction:row;align-items:center;gap:6px">Filter<select id="task-filter">${opt(filt)}</select></label></div>
  <div class="board">${col("todo", "To do")}${col("doing", "Doing")}${col("done", "Done")}</div>
  <div class="card" style="margin-top:16px"><div style="display:flex;gap:10px;align-items:end;flex-wrap:wrap"><h3 style="margin-right:auto">Activity log (daily campaign data)</h3>
    <label>Campaign<select id="act-camp">${camps.map((c) => `<option value="${esc(c.campaign_id)}" ${S.actCamp === c.campaign_id ? "selected" : ""}>${esc(c.campaign_name)}</option>`).join("")}</select></label></div>
    <form class="form" id="daily-form" style="margin:10px 0">
      <input type="hidden" name="id" value="${esc(ed.activity_id || "")}">
      <label>Date<input name="activity_date" type="date" required value="${esc(ed.activity_date || S.asOf)}"></label>
      <label>Impressions<input name="impressions" type="number" min="0" value="${esc(ed.impressions != null ? ed.impressions : "")}"></label>
      <label>Clicks<input name="clicks" type="number" min="0" value="${esc(ed.clicks != null ? ed.clicks : "")}"></label>
      <label>Sessions<input name="landing_page_sessions" type="number" min="0" value="${esc(ed.landing_page_sessions != null ? ed.landing_page_sessions : "")}"></label>
      <label>Form starts<input name="registration_starts" type="number" min="0" value="${esc(ed.registration_starts != null ? ed.registration_starts : "")}"></label>
      <label>Net spend ₹<input name="marketing_spend_inr" type="number" value="${esc(ed.marketing_spend_inr != null ? ed.marketing_spend_inr : "")}"></label>
      <button class="primary" type="submit">${ed.activity_id ? "Save row" : "Add day"}</button>${ed.activity_id ? '<button type="button" id="daily-cancel">Cancel</button>' : ""}
    </form>
    <div class="scroll" style="max-height:360px;overflow-y:auto"><table><thead><tr><th>Date</th><th class="n">Impr.</th><th class="n">Clicks</th><th class="n">Sessions</th><th class="n">Form starts</th><th class="n">Net spend</th><th>Source</th><th></th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${esc(r.activity_date)}</td><td class="n">${fmt(r.impressions)}</td><td class="n">${fmt(r.clicks)}</td><td class="n">${fmt(r.landing_page_sessions)}</td><td class="n">${fmt(r.registration_starts)}</td><td class="n">${inr(r.marketing_spend_inr)}</td><td class="muted">${esc(r.platform)}${r._edited ? " · edited" : ""}</td><td><button class="link" data-dedit="${esc(r.activity_id)}">Edit</button><button class="link" data-ddel="${esc(r.activity_id)}">Remove</button></td></tr>`).join("")}</tbody></table></div></div>
  <div class="grid2"><div class="card"><h3>Targets and budget versions</h3><table><thead><tr><th>From</th><th>Version</th><th class="n">Identified</th><th class="n">Regs</th><th class="n">Visitors</th><th class="n">Budget</th></tr></thead><tbody>
    ${S.ds.T.targets.map((t) => `<tr><td>${esc(String(t.effective_at).slice(0, 10))}</td><td>${esc(t.target_version)}</td><td class="n">${fmt(t.identified_external_people_goal)}</td><td class="n">${fmt(t.registration_goal)}</td><td class="n">${fmt(t.unique_external_visitors_goal)}</td><td class="n">${inr(t.marketing_budget_inr)}</td></tr>`).join("")}</tbody></table>
    <form class="form" id="tgt-form" style="margin-top:10px"><label>Effective from<input name="effective_at" type="date" required value="${esc(S.asOf)}"></label><label>Version name<input name="target_version" required value="Revised plan"></label>
    <label>Identified goal<input name="identified_external_people_goal" type="number" required></label><label>Registration goal<input name="registration_goal" type="number" required></label>
    <label>Visitor goal<input name="unique_external_visitors_goal" type="number" required></label><label>Budget ₹<input name="marketing_budget_inr" type="number" required></label><button class="primary" type="submit">Add version</button></form></div>
  <div class="card"><h3>Change log</h3>${S.log.slice(-12).reverse().map((l) => `<div class="att"><div class="t">${esc(l.what)}<div class="muted">${esc(new Date(l.at).toLocaleString())}</div></div></div>`).join("") || '<p class="muted">No changes yet.</p>'}</div></div>`;
}

const PRESETS = {
  actual: { beta: 0.6, budget: null, lift: 0, liftPaid: 0, walkins: 125, cont: false },
  base: { beta: 0.6, budget: { C01: 61600, C02: 27900, C03: 17700, C04: 77300, C05: 47200, C06: 27700, C07: 30300 }, lift: 4, liftPaid: 4, walkins: 125, cont: false, extra: 10000 },
  stretch: { beta: 0.7, budget: { C01: 38100, C02: 27900, C03: 17700, C04: 71300, C05: 47200, C06: 27700, C07: 19800 }, lift: 6, liftPaid: 6, walkins: 200, cont: true, extra: 10000 },
};
function planParams() {
  if (!S.plan) S.plan = JSON.parse(JSON.stringify(PRESETS.base));
  const p = S.plan, cm = Engine.campaignMetrics(S.ds, S.ds.range.end).campaigns.filter((c) => c.campaign_id !== "_none");
  if (!p.budget) p.budget = Object.fromEntries(cm.map((c) => [c.campaign_id, c.net_spend_inr]));
  const lift = { all: p.lift / 100 }; for (const id of ["C02", "C03"]) lift[id] = (p.lift + p.liftPaid) / 100;
  const fixed = []; if (p.extra) fixed.push({ name: "Show-up engine", cost: p.extra, visitors: 0 }); if (p.cont) fixed.push({ name: "College contingents", cost: 40000, visitors: 600 });
  return { beta: p.beta, budget: p.budget, show_lift: lift, walkins: p.walkins, fixed_programmes: fixed };
}
function viewPlan() {
  const prm = planParams(), r = Engine.scenario(S.ds, prm), p = S.plan;
  const tg = Engine.targetsAt(S.ds, S.ds.range.end) || {}, budget = tg.marketing_budget_inr || 0;
  const ov = Engine.overview(S.ds, S.ds.range.end), days = Object.values(ov.visitors_by_day);
  const peakShare = ov.verified_external_visitors ? Math.max(...days, 0) / ov.verified_external_visitors : 0.7;
  const cap = p.capacity || 2500, peak = Math.round(r.total_visitors * peakShare);
  const sl = (id, label, min, max, step, val, f) => `<div class="slider"><label for="${id}" style="color:var(--ink);font-size:14px">${label}</label><input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${val}"><span class="n" style="text-align:right">${f(val)}</span></div>`;
  return `<section class="finding"><h1>Plan 2026: ${fmt(r.total_visitors)} visitors for ${inr(r.total_spend)}</h1>
  <p>Each channel’s registrations scale as (spend ÷ 2025 spend)<sup>β</sup> from its 2025 actuals, times its 2025 show rate plus any lift. Rates are sourced; β, lift, walk-ins and programmes are assumptions. The deck’s base and stretch cases are the presets.</p></section>
  <div class="grid2"><div class="card"><div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px"><button data-preset="actual">2025 actual</button><button data-preset="base">Base case</button><button data-preset="stretch">Stretch case</button></div>
    ${r.channels.map((c) => sl("b-" + c.campaign_id, esc(c.campaign_name), 0, Math.max(150000, c.spend_2025 * 3), 500, p.budget[c.campaign_id], inr)).join("")}
    <hr style="border:0;border-top:1px solid var(--line)">
    ${sl("p-beta", "β (diminishing returns)", 0.3, 0.9, 0.05, p.beta, (v) => (+v).toFixed(2))}
    ${sl("p-lift", "Show-up lift, all (pts)", 0, 15, 1, p.lift, (v) => "+" + v)}
    ${sl("p-liftp", "Extra lift paid/creators", 0, 10, 1, p.liftPaid, (v) => "+" + v)}
    ${sl("p-walk", "Walk-ins", 0, 400, 5, p.walkins, fmt)}
    ${sl("p-extra", "Show-up engine cost", 0, 30000, 1000, p.extra || 0, inr)}
    ${sl("p-cap", "Venue capacity / day", 1000, 5000, 100, cap, fmt)}
    <label style="flex-direction:row;align-items:center;gap:8px;color:var(--ink);font-size:14px;margin-top:6px"><input type="checkbox" id="p-cont" ${p.cont ? "checked" : ""} style="min-height:0">College contingents (₹40k, 30 colleges × 25 × 80% = 600 visitors, assumed)</label></div>
  <div><div class="card"><div class="muted">Projected verified visitors</div><div class="big">${fmt(r.total_visitors)}</div>
    <p>${inr(r.cost_per_visitor)} per visitor · spend ${inr(r.total_spend)} of ${inr(budget)} budget <b style="color:${r.total_spend > budget ? "var(--hotink)" : "var(--good)"}">${r.total_spend > budget ? "over by " + inr(r.total_spend - budget) : "within budget"}</b></p>
    <p>Peak day ≈ ${fmt(peak)} (${pct(peakShare * 100)} of unique visitors came on the busiest 2025 day) vs capacity ${fmt(cap)}: <b style="color:${peak > cap * 0.9 ? "var(--hotink)" : "var(--good)"}">${peak > cap ? "over capacity" : peak > cap * 0.9 ? "above 90% of capacity: plan timed entry" : "fits"}</b></p></div>
    <div class="card scroll"><table><thead><tr><th>Channel</th><th class="n">2025 ₹</th><th class="n">Plan ₹</th><th class="n">Show</th><th class="n">2025</th><th class="n">Plan</th></tr></thead><tbody>
    ${r.channels.map((c) => `<tr><td>${esc(c.campaign_name)}${c.warning ? `<div class="muted" style="color:var(--hotink)">${esc(c.warning)}</div>` : ""}</td><td class="n">${inr(c.spend_2025)}</td><td class="n">${inr(c.spend_plan)}</td><td class="n">${pct(c.show_rate_plan_pct)}</td><td class="n">${fmt(c.visitors_2025)}</td><td class="n">${fmt(c.visitors_plan)}</td></tr>`).join("")}
    <tr><td>Walk-ins + programmes</td><td></td><td class="n">${inr(r.total_spend - r.channel_spend)}</td><td></td><td class="n">125</td><td class="n">${fmt(r.total_visitors - r.channels.reduce((a, c) => a + c.visitors_plan, 0))}</td></tr></tbody></table></div></div></div>`;
}

function viewData() {
  const a = A(), L = S.ds.log, aiKey = (() => { try { return localStorage.getItem("cfgc:gemini") ? "saved" : ""; } catch (e) { return ""; } })();
  return `<section class="finding"><h1>Data, assumptions and settings</h1><p>Source: CampusFest 2025 attendee workbook (synthetic). The app cleans the raw rows itself on every load, so edits and replaced tables go through the same rules.</p></section>
  <div class="grid2"><div class="card"><h3>Cleaning applied</h3><table><thead><tr><th>Table</th><th class="n">Raw rows</th><th class="n">Kept</th><th class="n">Import copies removed</th></tr></thead><tbody>
    ${Object.entries(L).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="n">${fmt(v.raw)}</td><td class="n">${fmt(v.kept)}</td><td class="n">${fmt(v.dropped)}</td></tr>`).join("")}</tbody></table>
    <ul class="muted"><li>Snapshot = end of the selected day (IST); later records are ignored, including status changes.</li><li>Registration status = latest history version at the snapshot.</li><li>Visitors = distinct <b>external</b> people with an <b>admitted + verified</b> check-in (internal, staff, test, denied and pending excluded).</li><li>Attribution = the campaign recorded on the person / registration (first touch). Walk-ins are unattributed.</li><li>Spend = net ledger amount (credits are negative).</li></ul></div>
  <div class="card"><h3>Assumptions (used before the event and for flags)</h3><form class="form" id="as-form">
    <label>Show rate of confirmed registrants<input name="show_rate_confirmed" type="number" step="0.01" min="0" max="1" value="${a.show_rate_confirmed}"></label>
    <label>Expected walk-ins<input name="walkins" type="number" min="0" value="${a.walkins}"></label>
    <label>Scale if ₹/visitor ≤<input name="scale_cpv" type="number" min="0" value="${a.scale_cpv}"></label>
    <label>Stop if ₹/visitor ≥<input name="stop_cpv" type="number" min="0" value="${a.stop_cpv}"></label>
    <label>Min spend before flagging ₹<input name="min_spend_for_flag" type="number" min="0" value="${a.min_spend_for_flag}"></label>
    <button class="primary" type="submit">Save assumptions</button></form>
    <p class="note">The 75% default is a planning assumption. Replaying 2025 before 12 Apr, note that 2025’s observed rate (77%) is only known after the event.</p></div></div>
  <div class="grid2"><div class="card"><h3>Replace a source table from CSV</h3><p class="muted">Use the source CSV columns (e.g. daily: activity_id, campaign_id, activity_date, impressions, clicks, reported_reach, landing_page_sessions, registration_starts, marketing_spend_inr, platform). Applies to this session only; use the Activity log for saved edits.</p>
    <div class="form"><label>Table<select id="csv-table">${["daily", "campaigns", "people", "interactions", "registrations", "reg_history", "checkins", "targets"].map((t) => `<option>${t}</option>`).join("")}</select></label><label>CSV file<input type="file" id="csv-file" accept=".csv,text/csv"></label></div>
    ${S.tables ? `<p class="note">Replaced this session: ${esc(Object.keys(S.tables).join(", "))}. <button class="link" id="csv-clear">Restore originals</button></p>` : ""}</div>
  <div class="card"><h3>Storage and reset</h3><p>Saving to: <b>${esc(S.store.mode)}</b>.</p>
    <div style="display:flex;gap:8px;flex-wrap:wrap"><button id="reset-edits">${S.armReset ? "Click again to confirm reset" : "Reset data edits to original"}</button><button id="copy-state">Copy edits + tasks as JSON</button></div>
    <h3 style="margin-top:14px">AI provider</h3><p class="muted" id="prov-note"></p>
    <form class="form" id="key-form"><label style="grid-column:span 2">Gemini API key (only used when not running inside Claude; kept in this browser)<input name="key" type="password" placeholder="${aiKey ? "saved — paste to replace" : "AIza…"}"></label><button type="submit">Save key</button></form></div></div>`;
}

/* ---------------- render + events ---------------- */
function render() {
  while (observers.length) observers.pop().disconnect();
  const m = $("#main"); const tab = S.tab;
  document.querySelectorAll("nav.tabs a").forEach((a) => a.classList.toggle("on", a.dataset.tab === tab));
  const ph = Engine.phase(S.ds, S.asOf); const pe = $("#phase"); pe.textContent = ph; pe.className = "pill " + (ph === "post-event" ? "scale" : ph === "during event" ? "change" : "na");
  $("#asof-date").value = S.asOf; $("#asof-range").value = dayIndex(S.asOf);
  $("#store-mode").textContent = "Saving to " + S.store.mode;
  m.innerHTML = tab === "campaigns" ? viewCampaigns() : tab === "execution" ? viewExecution() : tab === "plan" ? viewPlan() : tab === "data" ? viewData() : viewOverview();
  bind(tab);
  if (window.GCAI && window.GCAI.refreshProvider) window.GCAI.refreshProvider();
}
const dayIndex = (d) => Math.round((Date.parse(d + "T00:00:00Z") - Date.parse(S.ds.range.start + "T00:00:00Z")) / 864e5);
function bind(tab) {
  if (tab === "overview") afterOverview();
  if (tab === "campaigns") {
    document.querySelectorAll("tr[data-c]").forEach((tr) => tr.addEventListener("click", () => { S.sel = S.sel === tr.dataset.c ? null : tr.dataset.c; render(); }));
    const f = $("#camp-form"); if (f) {
      f.addEventListener("submit", (e) => { e.preventDefault(); const fd = Object.fromEntries(new FormData(f)); fd.planned_budget_inr = fd.planned_budget_inr ? +fd.planned_budget_inr : null; actions.updateCampaign(S.sel, fd).then(() => toast("Campaign saved")); });
      $("#camp-task").addEventListener("click", () => { const c = S.ds.campaignById.get(S.sel); openTaskForm({ title: "Follow up: " + c.campaign_name, campaign_id: c.campaign_id, owner: c.owner_name }); });
    }
  }
  if (tab === "execution") {
    $("#task-form").addEventListener("submit", (e) => { e.preventDefault(); const fd = Object.fromEntries(new FormData(e.target)); S.taskDraft = null; actions.addTask(fd).then(() => toast("Task added")); });
    $("#task-filter").addEventListener("change", (e) => { S.taskFilter = e.target.value; render(); });
    document.querySelectorAll("[data-tstatus]").forEach((s) => s.addEventListener("change", () => actions.updateTask(s.dataset.tstatus, { status: s.value })));
    document.querySelectorAll("[data-tdel]").forEach((b) => b.addEventListener("click", () => actions.deleteTask(b.dataset.tdel)));
    $("#act-camp").addEventListener("change", (e) => { S.actCamp = e.target.value; S.dailyDraft = null; render(); });
    document.querySelectorAll("[data-dedit]").forEach((b) => b.addEventListener("click", () => { S.dailyDraft = S.ds.T.daily.find((r) => r.activity_id === b.dataset.dedit); render(); $("#daily-form").scrollIntoView({ block: "center" }); }));
    document.querySelectorAll("[data-ddel]").forEach((b) => b.addEventListener("click", () => actions.deleteDaily(b.dataset.ddel).then(() => toast("Row removed"))));
    const dc = $("#daily-cancel"); if (dc) dc.addEventListener("click", () => { S.dailyDraft = null; render(); });
    $("#daily-form").addEventListener("submit", (e) => { e.preventDefault(); const fd = Object.fromEntries(new FormData(e.target)); const id = fd.id; delete fd.id;
      for (const k of ["impressions", "clicks", "landing_page_sessions", "registration_starts", "marketing_spend_inr"]) fd[k] = fd[k] === "" ? (id ? undefined : 0) : +fd[k];
      Object.keys(fd).forEach((k) => fd[k] === undefined && delete fd[k]); fd.campaign_id = S.actCamp; S.dailyDraft = null;
      actions.upsertDaily(id || null, fd).then(() => toast("Activity saved — analytics updated")); });
    $("#tgt-form").addEventListener("submit", (e) => { e.preventDefault(); const fd = Object.fromEntries(new FormData(e.target)); fd.effective_at += " 00:00:00";
      for (const k of ["identified_external_people_goal", "registration_goal", "unique_external_visitors_goal", "marketing_budget_inr"]) fd[k] = +fd[k]; actions.addTargets(fd).then(() => toast("Targets added")); });
  }
  if (tab === "plan") {
    const p = S.plan, upd = () => render();
    document.querySelectorAll("[data-preset]").forEach((b) => b.addEventListener("click", () => { S.plan = JSON.parse(JSON.stringify(PRESETS[b.dataset.preset])); S.plan.capacity = p.capacity; upd(); }));
    document.querySelectorAll('input[id^="b-"]').forEach((i) => i.addEventListener("change", () => { p.budget[i.id.slice(2)] = +i.value; upd(); }));
    const on = (id, k) => $("#" + id).addEventListener("change", (e) => { p[k] = +e.target.value; upd(); });
    on("p-beta", "beta"); on("p-lift", "lift"); on("p-liftp", "liftPaid"); on("p-walk", "walkins"); on("p-extra", "extra"); on("p-cap", "capacity");
    $("#p-cont").addEventListener("change", (e) => { p.cont = e.target.checked; upd(); });
    document.querySelectorAll('.slider input[type=range]').forEach((i) => i.addEventListener("input", () => { i.nextElementSibling.textContent = i.id.startsWith("b-") || i.id === "p-extra" ? inr(+i.value) : i.value; }));
  }
  if (tab === "data") {
    $("#as-form").addEventListener("submit", (e) => { e.preventDefault(); const fd = Object.fromEntries(new FormData(e.target)); for (const k in fd) fd[k] = +fd[k]; actions.setAssumptions(fd).then(() => toast("Assumptions saved")); });
    $("#reset-edits").addEventListener("click", () => { if (!S.armReset) { S.armReset = true; render(); setTimeout(() => { S.armReset = false; }, 5000); return; } S.armReset = false; actions.resetEdits().then(() => toast("Edits reset")); });
    $("#copy-state").addEventListener("click", () => { navigator.clipboard.writeText(JSON.stringify({ edits: S.edits, tasks: S.tasks, assumptions: S.assumptions }, null, 1)).then(() => toast("Copied"), () => toast("Clipboard not available here")); });
    $("#csv-file").addEventListener("change", (e) => { const f = e.target.files[0]; if (!f) return; f.text().then((txt) => { const t = parseCSV(txt); const name = $("#csv-table").value;
      const need = S.raw[name].cols.filter((c) => !t.cols.includes(c)); if (need.length) { toast("Missing columns: " + need.join(", ")); return; }
      const numCols = new Set(S.raw[name].cols.filter((c, i) => S.raw[name].rows.some((r) => typeof r[i] === "number")));
      const rows = t.rows.map((r) => S.raw[name].cols.map((c) => { const v = r[t.cols.indexOf(c)]; return v === "" ? null : numCols.has(c) ? +v : String(v).replace("T", " ").replace(/\+05:30$/, ""); }));
      S.tables = Object.assign({}, S.tables, { [name]: { cols: S.raw[name].cols, rows } }); rebuild(); logChange(`Table ${name} replaced from CSV (${rows.length} rows, session only)`); render(); toast(name + " replaced"); }); });
    const cc = $("#csv-clear"); if (cc) cc.addEventListener("click", () => { S.tables = null; rebuild(); render(); });
    $("#key-form").addEventListener("submit", (e) => { e.preventDefault(); const k = new FormData(e.target).get("key"); try { localStorage.setItem("cfgc:gemini", k); toast("Key saved in this browser"); } catch (er) { toast("Could not save key"); } render(); });
  }
}
function parseCSV(txt) {
  const rows = []; let row = [], cur = "", q = false;
  for (let i = 0; i < txt.length; i++) { const ch = txt[i];
    if (q) { if (ch === '"') { if (txt[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true; else if (ch === ",") { row.push(cur); cur = ""; } else if (ch === "\n" || ch === "\r") { if (ch === "\r" && txt[i + 1] === "\n") i++; row.push(cur); rows.push(row); row = []; cur = ""; } else cur += ch; }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  const cols = rows.shift().map((c) => c.trim()); return { cols, rows: rows.filter((r) => r.length > 1) };
}

function setAsOf(d) { if (d < S.ds.range.start) d = S.ds.range.start; if (d > S.ds.range.end) d = S.ds.range.end; S.asOf = d; render(); }
function route() { const h = location.hash.slice(1); if (["overview", "campaigns", "execution", "plan", "data"].includes(h)) S.tab = h; render(); }

async function init() {
  const res = await fetch("seed.json"); S.raw = await res.json();
  S.store = localStore();
  try {
    if (window.claude && window.claude.use) {
      const db = await Promise.race([window.claude.use("db"), new Promise((r) => setTimeout(() => r(null), 6000))]);
      if (db) {
        let canWrite = null;
        try { const u = await Promise.race([window.claude.use("user"), new Promise((r) => setTimeout(() => r(null), 4000))]); if (u && u.can) canWrite = await u.can("data.write"); } catch (e) { canWrite = null; }
        if (canWrite === false) { S.store = localStore(); S.store.mode = "this browser (view-only access to the shared copy)"; }
        else S.store = dbStore(db);
      }
    }
  } catch (e) { /* stay on localStorage */ }
  let st; try { st = await Promise.race([S.store.load(), new Promise((_, j) => setTimeout(() => j(new Error("timeout")), 10000))]); } catch (e) { S.store = localStore(); st = await S.store.load(); toast("Shared storage unreachable: saving in this browser"); }
  if (st.edits) S.edits = Object.assign({ campaigns: {}, daily: {}, targets: [] }, st.edits);
  if (st.assumptions) S.assumptions = st.assumptions;
  S.tasks = st.tasks || []; S.log = st.log || [];
  rebuild();
  S.asOf = S.ds.range.end;
  const rg = $("#asof-range"); rg.min = 0; rg.max = dayIndex(S.ds.range.end); rg.step = 1;
  $("#asof-date").min = S.ds.range.start; $("#asof-date").max = S.ds.range.end;
  rg.addEventListener("input", () => { S.asOf = Engine.addDays(S.ds.range.start, +rg.value); $("#asof-date").value = S.asOf; });
  rg.addEventListener("change", () => setAsOf(Engine.addDays(S.ds.range.start, +rg.value)));
  $("#asof-date").addEventListener("change", (e) => e.target.value && setAsOf(e.target.value));
  window.addEventListener("hashchange", route);
  S.store.subscribe((kind, v) => { if (S.store.local) return; if (kind === "tasks") { S.tasks = v; } if (kind === "edits") { S.edits = Object.assign({ campaigns: {}, daily: {}, targets: [] }, v); rebuild(); } render(); });
  route();
  document.dispatchEvent(new Event("gc-ready"));
}

window.GC = { S, actions, A, esc, fmt, inr, render, openTaskForm, setAsOf, get ds() { return S.ds; } };
init().catch((e) => { $("#main").innerHTML = `<p class="note">Could not load data: ${esc(e.message)}</p>`; });
}
