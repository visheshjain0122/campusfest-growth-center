/* AI growth analyst: tool-calling agent over the live app data.
   Provider: Claude via the page's `sample` capability when running on claude.ai; otherwise Gemini with a key the user saves. */
{
const $ = (s) => document.querySelector(s);
const msgs = () => $("#msgs");
const history = []; // [{role, content}] user/assistant text only
let pending = {}; let busy = false; let sampleFn = null; let provider = "none"; let relay = null;

function resolveCampaign(q) {
  if (!q) return null;
  const cs = GC.ds.T.campaigns, s = String(q).toLowerCase().trim();
  const hit = cs.find((c) => c.campaign_id.toLowerCase() === s) || cs.find((c) => c.campaign_name.toLowerCase() === s) || cs.find((c) => c.campaign_name.toLowerCase().includes(s) || s.includes(c.campaign_name.toLowerCase())) || cs.find((c) => c.channel.toLowerCase().replace("_", " ") === s.replace("_", " "));
  if (!hit) throw new Error(`No campaign matches "${q}". Campaigns: ${cs.map((c) => c.campaign_id + " " + c.campaign_name).join("; ")}`);
  return hit.campaign_id;
}
const asOf = (d) => {
  const r = GC.ds.range; if (!d) return GC.S.asOf;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error("as_of must be YYYY-MM-DD");
  if (d < r.start || d > r.end) throw new Error(`as_of ${d} is outside the data (${r.start} to ${r.end})`); return d;
};
function calc(expr) {
  if (!/^[\d\s+\-*/().,%]+$/.test(expr)) throw new Error("only numbers and + - * / ( ) % are allowed");
  const v = Function('"use strict";return (' + expr.replace(/,/g, "").replace(/(\d+(\.\d+)?)%/g, "($1/100)") + ")")();
  if (!isFinite(v)) throw new Error("result is not a finite number"); return { expression: expr, result: Math.round(v * 1e6) / 1e6 };
}

const DICT = {
  event: "CampusFest 2025 (synthetic), two days, 12–13 Apr 2025, data covers 15 Jan–20 Apr 2025, currency INR.",
  definitions: {
    identified_external_people: "distinct external people first seen on or before the snapshot",
    registered_people: "distinct external people with a registration created on or before the snapshot",
    status: "latest registration status version effective at the snapshot: interested, confirmed, waitlisted, cancelled",
    verified_visitors: "distinct external people with at least one admitted + verified check-in (repeat admissions count once)",
    net_spend: "net posted marketing ledger, credits negative, tax not modelled",
    attribution: "campaign recorded as the person's first source / the registration's acquisition source; walk-ins are unattributed",
    impressions_clicks_sessions_reach: "anonymous platform event counts, not people; reach cannot be summed into unique people",
    cost_per_visitor: "after the event: spend ÷ verified visitors; before: spend ÷ (confirmed × assumed show rate)",
  },
  not_in_data: ["age, gender, college, city or any demographics", "ticket price, revenue or profit", "sponsor deals (separate dataset)", "survey reasons for not attending", "2026 actuals", "unique reach across days", "costs of staff time", "causal uplift of any campaign (attribution is observational)"],
  assumptions: "show rate for confirmed registrants before the event, expected walk-ins, flag thresholds, and all Plan 2026 parameters (beta, lift, programmes) are assumptions set in the app.",
};

const TOOLS = [
  { name: "get_overview", description: "Headline KPIs at a snapshot date: identified, registered, status counts, verified visitors, walk-ins, net spend, budget, targets in force, progress %, pace and projection with its method.", schema: { type: "object", properties: { as_of: { type: "string", description: "YYYY-MM-DD; defaults to the dashboard date" } } },
    run: (i) => Engine.overview(GC.ds, asOf(i.as_of), GC.A()) },
  { name: "get_campaign_metrics", description: "Per-campaign funnel at a snapshot: spend, impressions, clicks, CTR, sessions, identified, registered, status counts, cancel rate, visitors, reg→visit, ₹/registration, ₹/visitor (actual or predicted), scale/change/stop flag with reason, bottleneck stage vs portfolio, engagement counts. Optional single campaign (id or name).", schema: { type: "object", properties: { as_of: { type: "string" }, campaign: { type: "string" } } },
    run: (i) => { const r = Engine.campaignMetrics(GC.ds, asOf(i.as_of), GC.A()); if (i.campaign) { const id = resolveCampaign(i.campaign); r.campaigns = r.campaigns.filter((c) => c.campaign_id === id); } return r; } },
  { name: "get_timeseries", description: "Daily or weekly series for one metric: spend, impressions, clicks, landing_page_sessions, registration_starts, identified, registrations, cancellations, visitors. Optional campaign, start, end.", schema: { type: "object", properties: { metric: { type: "string" }, campaign: { type: "string" }, start: { type: "string" }, end: { type: "string" }, granularity: { type: "string", description: "day or week" } }, required: ["metric"] },
    run: (i) => Engine.timeseries(GC.ds, i.metric, { campaign_id: i.campaign ? resolveCampaign(i.campaign) : null, start: i.start, end: i.end || GC.S.asOf, granularity: i.granularity || "week" }) },
  { name: "get_registration_breakdown", description: "Registrations by current status and by lead time before the event, with visits and show rate per group (after the event only). Optional campaign.", schema: { type: "object", properties: { as_of: { type: "string" }, campaign: { type: "string" } } },
    run: (i) => Engine.registrationDetail(GC.ds, asOf(i.as_of), i.campaign ? resolveCampaign(i.campaign) : null) },
  { name: "get_engagement", description: "Identified-person actions (page visits, brochure downloads, emails sent/opened/clicked, questions, opt-outs) and show rate of registrants with vs without each action (correlational). Optional campaign.", schema: { type: "object", properties: { as_of: { type: "string" }, campaign: { type: "string" } } },
    run: (i) => Engine.engagementDetail(GC.ds, asOf(i.as_of), i.campaign ? resolveCampaign(i.campaign) : null) },
  { name: "get_checkins", description: "Check-in records by person type, result, verification and source; verified visitors; visitors on both days; import copies removed.", schema: { type: "object", properties: { as_of: { type: "string" } } },
    run: (i) => Engine.checkinDetail(GC.ds, asOf(i.as_of)) },
  { name: "search_people", description: "Count and list (max 25) people matching filters: campaign, registration status at the dashboard date, attended (true/false), person_type, name contains. Names can repeat; person_id is identity.", schema: { type: "object", properties: { campaign: { type: "string" }, status: { type: "string" }, attended: { type: "boolean" }, person_type: { type: "string" }, name: { type: "string" }, limit: { type: "number" } } },
    run: (i) => { const ds = GC.ds, s = Engine.snapshot(ds, GC.S.asOf), cid = i.campaign ? resolveCampaign(i.campaign) : null;
      const regBy = new Map(s.regs.map((x) => [x.reg.person_id, x]));
      const out = ds.T.people.filter((p) => p.first_seen_at <= s.t && (!i.person_type || p.person_type === i.person_type) && (!cid || p.first_campaign_id === cid) && (!i.name || p.person_name.toLowerCase().includes(String(i.name).toLowerCase()))
        && (!i.status || (regBy.get(p.person_id) || {}).status === i.status) && (i.attended == null || s.visitors.has(p.person_id) === i.attended));
      return { as_of: GC.S.asOf, count: out.length, sample: out.slice(0, Math.min(i.limit || 15, 25)).map((p) => ({ person_id: p.person_id, name: p.person_name, type: p.person_type, campaign: p.first_campaign_id, status: (regBy.get(p.person_id) || {}).status || null, attended: s.visitors.has(p.person_id) })) }; } },
  { name: "run_scenario", description: "2026 allocation model from 2025 channel actuals: budget per campaign (map of campaign id or name → ₹; unspecified = 2025 spend), beta (diminishing returns, default 0.6), show_lift_pts (added to every channel's show rate), walkins (default 125), include_contingents (₹40k, +600 assumed), showup_engine_cost (₹). Returns visitors and ₹/visitor per channel and total.", schema: { type: "object", properties: { budget: { type: "object" }, beta: { type: "number" }, show_lift_pts: { type: "number" }, walkins: { type: "number" }, include_contingents: { type: "boolean" }, showup_engine_cost: { type: "number" } } },
    run: (i) => { const b = {}; for (const [k, v] of Object.entries(i.budget || {})) b[resolveCampaign(k)] = +v; const fx = [];
      if (i.showup_engine_cost) fx.push({ name: "Show-up engine", cost: +i.showup_engine_cost, visitors: 0 }); if (i.include_contingents) fx.push({ name: "College contingents", cost: 40000, visitors: 600 });
      const r = Engine.scenario(GC.ds, { beta: i.beta, budget: b, show_lift: { all: (i.show_lift_pts || 0) / 100 }, walkins: i.walkins, fixed_programmes: fx });
      const tg = Engine.targetsAt(GC.ds, GC.ds.range.end); r.budget_available_inr = tg && tg.marketing_budget_inr; return r; } },
  { name: "list_tasks", description: "Tasks in the management tool, optionally filtered by status (todo, doing, done), campaign or owner.", schema: { type: "object", properties: { status: { type: "string" }, campaign: { type: "string" }, owner: { type: "string" } } },
    run: (i) => { const cid = i.campaign ? resolveCampaign(i.campaign) : null; const t = GC.S.tasks.filter((x) => (!i.status || x.status === i.status) && (!cid || x.campaign_id === cid) && (!i.owner || String(x.owner || "").toLowerCase().includes(i.owner.toLowerCase())));
      return { count: t.length, tasks: t.map((x) => ({ id: x.id, title: x.title, campaign_id: x.campaign_id, owner: x.owner, due: x.due, priority: x.priority, status: x.status, source: x.source, notes: x.notes })) }; } },
  { name: "get_change_log", description: "Recent user edits to data, targets, assumptions and tasks (most recent last).", schema: { type: "object", properties: {} }, run: () => ({ entries: GC.S.log.slice(-30), data_edits_active: { campaign_overrides: Object.keys(GC.S.edits.campaigns).length, activity_rows_changed: Object.keys(GC.S.edits.daily).length, added_target_versions: GC.S.edits.targets.length, tables_replaced: GC.S.tables ? Object.keys(GC.S.tables) : [] } }) },
  { name: "get_data_dictionary", description: "Definitions, what the data does NOT contain, and which numbers are assumptions. Call before saying the data cannot answer something.", schema: { type: "object", properties: {} }, run: () => Object.assign({}, DICT, { assumption_values: GC.A(), dashboard_as_of: GC.S.asOf, campaigns: GC.ds.T.campaigns.map((c) => ({ id: c.campaign_id, name: c.campaign_name, channel: c.channel, owner: c.owner_name, status: c.status, audience: c.target_audience })) }) },
  { name: "calculate", description: "Exact arithmetic on numbers you already have, e.g. '274000/2050' or '(2200-2050)/2200*100'.", schema: { type: "object", properties: { expression: { type: "string" } }, required: ["expression"] }, run: (i) => calc(i.expression) },
  { name: "propose_task", description: "Propose a new task. Shows a card the user must confirm; nothing is created until they click Confirm.", schema: { type: "object", properties: { title: { type: "string" }, campaign: { type: "string" }, owner: { type: "string" }, due: { type: "string", description: "YYYY-MM-DD" }, priority: { type: "string", description: "high, medium or low" }, notes: { type: "string", description: "why, with the numbers behind it" } }, required: ["title", "notes"] },
    run: (i) => propose("task", { title: i.title, campaign_id: i.campaign ? resolveCampaign(i.campaign) : "", owner: i.owner || (i.campaign ? GC.ds.campaignById.get(resolveCampaign(i.campaign)).owner_name : ""), due: i.due || "", priority: i.priority || "medium", notes: i.notes || "" }) },
  { name: "propose_task_update", description: "Propose changing a task's status, owner, due date or priority. Needs user confirmation.", schema: { type: "object", properties: { task_id: { type: "string" }, status: { type: "string" }, owner: { type: "string" }, due: { type: "string" }, priority: { type: "string" } }, required: ["task_id"] },
    run: (i) => { const t = GC.S.tasks.find((x) => x.id === i.task_id); if (!t) throw new Error("no task with id " + i.task_id + "; call list_tasks"); const patch = {}; for (const k of ["status", "owner", "due", "priority"]) if (i[k]) patch[k] = i[k]; return propose("task_update", { task_id: t.id, title: t.title, patch }); } },
  { name: "propose_campaign_update", description: "Propose changing a campaign's status (active, paused, stopped, scaling), planned budget, owner or notes. Needs user confirmation.", schema: { type: "object", properties: { campaign: { type: "string" }, status: { type: "string" }, planned_budget_inr: { type: "number" }, owner_name: { type: "string" }, notes: { type: "string" } }, required: ["campaign"] },
    run: (i) => { const id = resolveCampaign(i.campaign); const patch = {}; for (const k of ["status", "planned_budget_inr", "owner_name", "notes"]) if (i[k] != null && i[k] !== "") patch[k] = i[k]; return propose("campaign", { campaign_id: id, name: GC.ds.campaignById.get(id).campaign_name, patch }); } },
];

function system() {
  const ds = GC.ds, o = Engine.overview(ds, GC.S.asOf, GC.A());
  return `You are the AI growth analyst inside the CampusFest Growth Center, used by the festival's attendee-growth team.
Context now: dashboard snapshot date ${GC.S.asOf} (${o.phase}); data covers ${ds.range.start} to ${ds.range.end}; event ${ds.range.eventStart} to ${ds.range.eventEnd}. Targets in force: ${o.targets ? o.targets.version : "none"}. ${GC.S.tables ? "User replaced tables this session: " + Object.keys(GC.S.tables).join(", ") + "." : ""} ${Object.keys(GC.S.edits.daily).length + Object.keys(GC.S.edits.campaigns).length ? "The user has edited data; tools always return the edited, current state." : ""}
Rules:
1. Every number you state must come from a tool result in this conversation (or a calculate call on such numbers). Never use outside knowledge for figures. Call tools again when the user changes date or data; do not reuse stale numbers.
2. Unless the user names a date, use the dashboard date. Say which snapshot date your numbers are for.
3. Separate evidence from inference: label assumptions (show-rate assumption, scenario parameters) and correlations (engagement vs attendance) as such. Attribution is observational, not causal.
4. If the data cannot answer (check get_data_dictionary), say so plainly in the first sentence, say what is missing, and offer the closest thing the data can show. Never guess.
5. Use calculate for any arithmetic beyond reading a number.
6. To create or change tasks or campaigns, call a propose_* tool. Never say something was created or changed: say it is waiting for the user's confirmation in the card. Only after a "[confirmed: …]" note may you treat it as done.
7. Style: answer first in one or two sentences, then up to 5 short bullets with the supporting numbers, then a recommended next step when useful. Plain text, no tables, no markdown headers. Use ₹ and Indian digit grouping.`;
}

function addMsg(cls, text) { const d = document.createElement("div"); d.className = "msg " + cls; d.textContent = text; msgs().appendChild(d); msgs().scrollTop = 1e9; return d; }
function propose(kind, body) {
  const id = "P" + (Object.keys(pending).length + 1);
  pending[id] = { kind, body, state: "pending" };
  const card = document.createElement("div"); card.className = "prop"; card.id = "prop-" + id;
  const line = kind === "task" ? `Create task: “${body.title}”` : kind === "task_update" ? `Update task “${body.title}”` : `Update campaign ${body.name}`;
  const det = kind === "task" ? [body.campaign_id && (GC.ds.campaignById.get(body.campaign_id) || {}).campaign_name, body.owner && "owner " + body.owner, body.due && "due " + body.due, body.priority + " priority"].filter(Boolean).join(" · ") : Object.entries(body.patch).map(([k, v]) => k.replace(/_/g, " ") + " → " + v).join(" · ");
  const t = document.createElement("div"); const b = document.createElement("b"); b.textContent = line; t.appendChild(b);
  const m = document.createElement("div"); m.className = "muted"; m.textContent = det + (body.notes ? " — " + body.notes : ""); t.appendChild(m); card.appendChild(t);
  const row = document.createElement("div"); row.className = "row";
  const ok = document.createElement("button"); ok.className = "primary"; ok.textContent = "Confirm";
  const no = document.createElement("button"); no.textContent = "Dismiss";
  ok.onclick = async () => { ok.disabled = no.disabled = true; try {
      let res;
      if (kind === "task") res = await GC.actions.addTask(Object.assign({ source: "ai" }, body));
      else if (kind === "task_update") res = await GC.actions.updateTask(body.task_id, body.patch);
      else res = await GC.actions.updateCampaign(body.campaign_id, body.patch);
      pending[id].state = "confirmed"; row.textContent = "Confirmed and saved."; history.push({ role: "user", content: `[confirmed: ${line}${res && res.id ? " (task id " + res.id + ")" : ""}]` }); history.push({ role: "assistant", content: "Noted, it is saved." });
    } catch (e) { row.textContent = "Failed: " + e.message; } };
  no.onclick = () => { pending[id].state = "dismissed"; row.textContent = "Dismissed."; history.push({ role: "user", content: `[dismissed: ${line}]` }); history.push({ role: "assistant", content: "Understood, not created." }); };
  row.append(ok, no); card.appendChild(row); msgs().appendChild(card); msgs().scrollTop = 1e9;
  return { status: "awaiting_user_confirmation", proposal_id: id, summary: line + (det ? " (" + det + ")" : "") };
}

function wrapTool(t) {
  return async (input) => {
    const label = Object.entries(input || {}).filter(([k]) => k !== "notes").map(([k, v]) => k + "=" + (typeof v === "object" ? JSON.stringify(v) : v)).join(", ");
    addMsg("tool", `↳ ${t.name}(${label})`);
    try { return t.run(input || {}); } catch (e) { return { error: e.message }; }
  };
}

async function askClaude(text) {
  const bubble = addMsg("a", "Thinking…");
  const tools = TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.schema, execute: wrapTool(t) }));
  const convo = [{ role: "user", content: system() + "\n\nAcknowledge with OK." }, { role: "assistant", content: "OK" }, ...history, { role: "user", content: text }];
  const r = await sampleFn(convo, { tools, cache: false, modelTier: "default", onText: ({ text }) => { bubble.textContent = text; msgs().appendChild(bubble); msgs().scrollTop = 1e9; } });
  bubble.textContent = r.text; msgs().appendChild(bubble); return r.text;
}

async function askGemini(text) {
  let key = "", model = "gemini-2.5-flash"; try { key = localStorage.getItem("cfgc:gemini") || ""; model = localStorage.getItem("cfgc:gemini_model") || model; } catch (e) {}
  if (!key && !(relay && relay.configured)) throw new Error("No AI provider here. The server relay is not configured (set GEMINI_API_KEY), so open the app on claude.ai or add a Gemini API key in Data & settings.");
  const decl = TOOLS.map((t) => ({ name: t.name, description: t.description, parameters: t.schema }));
  const contents = history.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
  contents.push({ role: "user", parts: [{ text }] });
  const wait = addMsg("tool", "Thinking…");
  try {
  for (let step = 0; step < 10; step++) {
    const url = key ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}` : "api/chat";
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 90000);
    let res, raw;
    try {
      res = await fetch(url, { method: "POST", signal: ctl.signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ systemInstruction: { parts: [{ text: system() }] }, contents, tools: [{ functionDeclarations: decl }], generationConfig: { temperature: 0.2 } }) });
      raw = await res.text();
    } catch (e) { throw new Error(e.name === "AbortError" ? "No reply from the model after 90 s. Try again, or check Vercel › Logs." : "Network error: " + e.message); }
    finally { clearTimeout(timer); }
    let j; try { j = JSON.parse(raw); } catch (e) { throw new Error(`Server returned ${res.status} (not JSON): ${raw.slice(0, 160)}`); }
    if (!res.ok) throw new Error((j.error && j.error.message) || "Gemini error " + res.status);
    if (j.promptFeedback && j.promptFeedback.blockReason) throw new Error("Blocked by the model: " + j.promptFeedback.blockReason);
    const parts = (j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
    contents.push({ role: "model", parts });
    const calls = parts.filter((p) => p.functionCall);
    if (!calls.length) { const fr = j.candidates && j.candidates[0] && j.candidates[0].finishReason; const out = parts.filter((p) => !p.thought).map((p) => p.text || "").join("").trim() || `(empty reply from the model${fr ? ", finish reason " + fr : ""}; ask again)`; addMsg("a", out); return out; }
    const responses = [];
    for (const c of calls) { const t = TOOLS.find((x) => x.name === c.functionCall.name); const r = t ? await wrapTool(t)(c.functionCall.args || {}) : { error: "unknown tool" }; responses.push({ functionResponse: { name: c.functionCall.name, response: { result: r } } }); }
    contents.push({ role: "user", parts: responses });
  }
  throw new Error("Stopped after 10 tool steps without an answer.");
  } finally { wait.remove(); }
}

async function send(text) {
  text = text.trim(); if (!text || busy) return; busy = true; $("#ai-send").disabled = true;
  addMsg("u", text);
  try {
    const out = provider === "claude" ? await askClaude(text) : await askGemini(text);
    history.push({ role: "user", content: text }, { role: "assistant", content: out });
    if (history.length > 30) history.splice(0, history.length - 30);
  } catch (e) {
    const code = e && e.code; addMsg("a err", code === "not_granted" ? "The AI needs permission to run on this page. Allow it when asked, or add a Gemini key in Data & settings." : code === "rate_limited" ? "Rate limited. Wait a moment and ask again." : "AI error: " + (e.message || code));
  }
  busy = false; $("#ai-send").disabled = false;
}

function hasKey() { try { return !!localStorage.getItem("cfgc:gemini"); } catch (e) { return false; } }
function refreshProvider() {
  const relayOn = relay && relay.configured, key = hasKey();
  const label = provider === "claude" ? "Claude" : key ? "Gemini (your key)" : relayOn ? "Gemini (" + relay.model + ")" : "not connected";
  const el = $("#ai-provider"); if (el) el.textContent = label;
  const pn = $("#prov-note"); if (pn) pn.textContent = provider === "claude" ? "Using Claude through this page (claude.ai)." : key ? "Using Gemini directly with the key saved in this browser." : relayOn ? "Using Gemini through this site's server relay; no key needed. A key saved below would be used instead." : "No AI connected: the server relay is not configured. Paste a Gemini key below (free from Google AI Studio).";
}
async function detect() {
  try { if (window.claude && window.claude.use) { sampleFn = await Promise.race([window.claude.use("sample"), new Promise((r) => setTimeout(() => r(null), 6000))]); } } catch (e) { sampleFn = null; }
  provider = sampleFn ? "claude" : "gemini";
  if (!sampleFn) { try { const r = await fetch("api/chat", { method: "GET" }); if (r.ok) relay = await r.json(); } catch (e) { relay = null; } }
  refreshProvider();
}

const CHIPS = ["Why did we miss the visitor goal?", "Which campaign should we cut, and why?", "Show rate by channel?", "Where is the biggest funnel bottleneck?", "Create a task to fix the weakest campaign", "What was the age split of attendees?"];
function setup() {
  const open = () => { document.body.classList.add("ai-open"); $("#ai-in").focus(); };
  $("#ai-open").onclick = open; $("#ai-close").onclick = () => document.body.classList.remove("ai-open");
  $("#ai-clear").onclick = () => { history.length = 0; pending = {}; msgs().innerHTML = ""; greet(); };
  $("#ai-form").addEventListener("submit", (e) => { e.preventDefault(); const v = $("#ai-in").value; $("#ai-in").value = ""; send(v); });
  $("#ai-in").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#ai-form").requestSubmit(); } });
  const ch = $("#chips"); CHIPS.forEach((c) => { const b = document.createElement("button"); b.type = "button"; b.textContent = c; b.onclick = () => { open(); send(c); }; ch.appendChild(b); });
  greet(); detect();
}
function greet() { addMsg("a", "I answer from the live campaign data at the dashboard date, show which lookups I ran, and say when the data can't answer. I can draft tasks or campaign changes for you to confirm."); }

window.GCAI = { refreshProvider, send, TOOLS, _calc: calc };
if (window.GC && GC.S.ds) setup(); else document.addEventListener("gc-ready", setup, { once: true });
}
