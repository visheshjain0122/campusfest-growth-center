# CampusFest Growth Center: Attendee Growth (Challenge A)

Risa Labs Growth APM assignment, IIT Bombay placement 2026. Author: Vishesh Jain (22b2467).

There are three deliverables:

1. A 3-slide strategy deck (PDF).
2. A working Growth Center: a dashboard, a campaign and task manager, and an embedded AI analyst.
3. This README.

**Live product:** <add your Vercel URL> (also on claude.ai: https://claude.ai/artifact/G2wiJUj5s7f1gkdD1XFtaY, sign-in required)

---

## 1. The decision in one paragraph

We chose **Challenge A (attendee growth)** in **Mumbai**.

In 2025 the festival drew **2,050 verified external visitors** against a goal of 2,200. Spend was ₹2.74L net, which is ₹134 per visitor. Two findings drive the plan:

- 31% of people who registered never came.
- Cost per visitor ranged from ₹69 to ₹108 for referrals, college partnerships, organic search, community groups and ambassadors, but was ₹274 for paid social and ₹337 for creators. Paid social and creators also had only half their registrants show up.

Moving the same ₹3.0L budget towards channels where registrants actually show up, and adding a show-up engine (reminders, confirmations, QR tickets), gives:

| Case | Visitors | Cost per visitor |
|---|---|---|
| Base | **2,690** | ₹111 |
| Stretch | **3,310** | ₹91 |
| Pessimistic | 2,318 | — |

The pessimistic case assumes heavy saturation and no improvement in show-up, and it still beats the 2025 goal.

## 2. Data handling: sourced facts vs assumptions

**Source.** `Attendee_Dataset.xlsx`, provided with the assignment. It describes CampusFest 2025, a synthetic two-day event on 12–13 April 2025, with records from 15 January to 20 April 2025.

The cleaning rules below come from the workbook's Read me and Field guide. They are applied by `web/engine.js` every time the page loads, and the same rules are mirrored in `app/metrics.py`.

| Rule | Effect on this data |
|---|---|
| Exact repeated stable IDs are import copies, so the first is kept | Dropped 2 daily-marketing rows, 4 registration-history rows and 20 check-ins |
| `person_id` is identity; names can repeat | 3 duplicate names, all kept as separate people |
| Full-state histories: use the latest version on or before the snapshot | Registration status and targets are both versioned this way |
| A snapshot means the end of the selected day (IST) and nothing later may appear | The date slider replays the campaign day by day |
| Attendance = a distinct **external** person with an **admitted + verified** check-in | Excludes 40 internal, staff and test people, 50 denied and 30 pending check-ins. Repeat admissions count once. |
| Spend is net ledger, with credits negative | 4 credit rows, −₹6,500 in total |
| Attribution = the source campaign recorded on the person or registration | 125 walk-ins are unattributed |

**A trap worth noting.** 40 internal registrations are recorded under *Organic Search*. Filtering to external people gives Organic 250 registrations, not 290.

**What the data cannot answer.** The AI analyst says so when asked about any of these:

- Demographics or college of attendees
- Ticket price or revenue
- Reasons for not attending
- Unique reach (daily reach figures cannot be summed into unique people)
- Causal uplift of any campaign
- Anything about 2026

**Outside sources used for the city choice** (sourced facts):

- University of Mumbai: 5.5L+ students across roughly 700+ affiliated colleges (Wikipedia, University of Mumbai; Careers360 lists 704–735 affiliated colleges).
- Mood Indigo, IIT Bombay: about 1.43–1.45 lakh footfall in 2018–19 and 1.5 lakh+ in 2022–23 (IIT Bombay news pages, Wikipedia).
- Mood Indigo 2025 stopped outsider entry after crowding at the gates (Careers360, 17 Dec 2025). This is why capacity is treated as a hard constraint.

## 3. The 2025 baseline, as of 20 April 2025 (all sourced from the dataset)

| Channel | Spend | Identified → registered → visited | Show rate | ₹ per registration | ₹ per visitor |
|---|---|---|---|---|---|
| College Partnerships | ₹31,000 | 500 → 450 → 385 | 86% | ₹69 | ₹81 |
| Student Referrals | ₹19,000 | 410 → 350 → 275 | 79% | ₹54 | ₹69 |
| Organic Search | ₹14,000 | 290 → 250 → 195 | 78% | ₹56 | ₹72 |
| Community Groups | ₹16,000 | 250 → 200 → 165 | 83% | ₹80 | ₹97 |
| Campus Ambassadors | ₹42,000 | 600 → 520 → 390 | 75% | ₹81 | ₹108 |
| Paid Social | ₹93,000 | 960 → 680 → 340 | 50% | ₹137 | ₹274 |
| Creator Partners | ₹59,000 | 490 → 350 → 175 | 50% | ₹169 | ₹337 |
| Walk-ins | — | 125 visitors | — | — | — |
| **Total** | **₹2,74,000** | **3,625 → 2,800 → 2,050** | **69%** | ₹98 | **₹134** |

Show rate means the share of registrants who were verified visitors.

**Registration status at the end:**

| Status | Registrations | How many came |
|---|---|---|
| Confirmed | 2,500 | 77% |
| Cancelled | 183 | none |
| Waitlisted | 88 | none |
| Interested | 29 | none |

**Other facts from the data:**

- Visitors by day: 1,430 on 12 April and 1,345 on 13 April. 725 people came on both days.
- Each visitor averaged 1.35 visit-days, and the busiest day held 70% of all unique visitors.
- Pace: 19% of registrations were in by 8 weeks before the event, 54% by 4 weeks and 78% by 2 weeks.
- Half of registrants confirmed within 72 hours.
- People who registered 42 or more days ahead showed up at 64%, against about 72% for later registrants.
- Registrants who downloaded the brochure showed up at 75%, against 62% for those who didn't. This is a correlation, not proof of cause.

## 4. Target model (slide 1)

Code: `app/model.py` (Python) and `Engine.scenario` in `web/engine.js`. The two give the same result.

**How the model works.** For each channel *i*:

- registrations_i(s) = R0_i × (s / S0_i)^β, where S0 and R0 are 2025 spend and registrations. This is a diminishing-returns curve: each extra rupee buys a little less than the one before.
- visitors_i = registrations_i × min(show_i + lift_i, 0.95)
- The budget is allocated in steps of ₹500, each step going to the channel with the highest extra visitors for that ₹500.
- Every channel keeps at least 30% of its 2025 spend so we keep learning from it.
- Spending caps per channel: ×2.5 for College Partnerships and Referrals; ×2 for Ambassadors, Organic and Community; ×1 for Paid Social and Creators.

**Assumptions** (everything else in the model is a 2025 actual):

| Parameter | Base | Stretch | Why |
|---|---|---|---|
| β (how fast returns fall) | 0.6 | 0.7 | Typical range for ad response curves is about 0.5–0.8. The pessimistic case uses 0.4. |
| Show-up lift | +4 points (+8 for paid social and creators) | +6 (+12) | Reminders and QR tickets. The 2025 gap between engaged and non-engaged registrants was 13 points. |
| Show-up engine cost | ₹10k | ₹10k | WhatsApp messaging and QR ticketing |
| Walk-ins | 125 | 200 | 2025 actual vs more on-ground buzz |
| College contingents | — | ₹40k for 600 visitors | 30 colleges × 25 confirmed × 80% show. No 2025 data, so this sits behind a pilot. |

**From 2025 to the target:**

| Step | Visitors | Change |
|---|---|---|
| 2025 actual | 2,050 | |
| Budget reallocation (₹2.9L to channels, ₹10k held back) | 2,542 | +492 |
| Show-up engine | **2,691 (base)** | +149 |
| College contingents (₹40k moved from other channels) | 3,073 | +382 net (600 gross, about 218 lost from the moved budget) |
| Stronger show-up lift | 3,142 | +69 |
| Less saturation (β 0.7) | 3,235 | +93 |
| More walk-ins | **3,310 (stretch)** | +75 |

**Downside check** (β 0.4): 2,464 visitors with the show-up lift, or 2,318 with no lift at all. Both are above 2,200.

**Capacity.** The stretch case means about 3,310 × 0.70 ≈ **2,310 people on the peak day**. Plan for 2,500 per day with timed entry; above roughly 3,500 unique visitors, capacity becomes the limit.

**Base allocation** (₹, with resulting visitors):

| Channel | Budget | Visitors |
|---|---|---|
| College Partnerships | ₹77.3k | 697 |
| Ambassadors | ₹61.6k | 517 |
| Referrals | ₹47.2k | 499 |
| Community | ₹30.3k | 254 |
| Organic | ₹27.7k | 309 |
| Paid Social | ₹27.9k | 192 |
| Creators | ₹17.7k | 99 |
| Show-up engine | ₹10k | — |
| Walk-ins | — | 125 |
| **Total** | **₹2,99,700** | **2,692** (rounded to 2,690) |

## 5. Prioritisation (slide 2)

**Framework.** Score = Impact × Confidence ÷ Effort (ICE):

- **Impact** = visitors the bet adds, taken from the model.
- **Confidence:** 0.9 if the rate is a 2025 channel actual, 0.7 if it is an actual plus an assumed lift, 0.4 if there is no 2025 data.
- **Effort:** 1 to 3, in people-weeks.

| Rank | Bet | Visitors added | Budget change | Score |
|---|---|---|---|---|
| 1 | Referral loop | +200 | +₹28k | 200 × 0.9 ÷ 1 = 180 |
| 2 | College partnerships + ambassadors | +380 | +₹66k | 380 × 0.9 ÷ 3 = 114 |
| 3 | Show-up engine | +150 | ₹10k | 150 × 0.7 ÷ 1 = 105 |
| 4 | Search + community content | +175 | +₹28k | 175 × 0.9 ÷ 2 = 79 |
| 5 | College contingents (stretch only) | +380 net | ₹40k moved | 380 × 0.4 ÷ 2 = 76 |

**What we cut.** Paid social and creators drop to a retargeting floor (₹1.52L → ₹46k). That costs 265 visitors but frees ₹1.06L.

**Budget balance.** +28 + 66 + 10 + 28 − 106 = **+₹26k**, which is exactly the budget headroom left unspent in 2025.

**What we reject:**

- A celebrity headliner night: it uses up the budget and creates a crowd and capacity risk.
- Billboards and print: no attribution, so they can't be tested.

## 6. Signals and thresholds (slide 3)

Before the event, actual visitors don't exist yet, so we use **predicted visitors = confirmed registrations × the assumed show rate** (75% by default, editable). Using 2025's real show rate before 12 April would leak a later outcome into an earlier snapshot.

The scale and stop thresholds are tied to 2025 numbers:

- **Stop at ₹250 per visitor**, which is close to paid social's ₹274.
- **₹80 per registration** for search and community, which is community's 2025 cost.
- **72-hour confirmation rate** against 2025's 50%.

The dashboard's flags use the same thresholds, and they can be edited in Data & settings.

## 7. The product

| Requirement | Where it is |
|---|---|
| Measure | **Overview** tab: KPIs against the target version in force, the cumulative funnel against goals, the funnel, the projection (with its method shown), and spend against budget. Every view follows the **as-of date slider**, so the campaign can be replayed at any snapshot. |
| Diagnose | **Campaigns** tab: per-campaign funnel, CTR, conversion at each stage, cancellation rate, ₹ per registration and per visitor (actual, or predicted before the event), the bottleneck stage compared with the portfolio average, and weekly spend and registrations. |
| Decide | Scale / change / stop flags with the reason shown. A "Needs attention" list with one-click task creation. **Plan 2026** tab: sliders for budget per channel, β, show-up lift, walk-ins, contingents and capacity, plus presets for 2025 actual, base and stretch. |
| Execute | **Execution** tab: a task board (create, change status, filter, delete), campaign edits (status, owner, planned budget, notes), an activity log (add, edit or remove daily rows, including spend), new target and budget versions, and a change log. Every edit is saved and rebuilds all analytics. |
| AI analyst | A docked chat panel. It runs a tool-calling agent with 15 tools over the live, edited data (see below). |

### AI analyst design

- **Grounding.** Tools return numbers computed by the same engine the dashboard uses, at the dashboard date unless the user names another. These include overview, campaign metrics, time series, registration and engagement breakdowns, check-ins, a people search, the scenario model, tasks, the change log, a data dictionary and a calculator. The system prompt forbids stating any number that didn't come from a tool. Each tool call is shown in the chat (↳ lines) so answers can be traced.
- **Uncertainty.** `get_data_dictionary` lists what the data doesn't contain and which values are assumptions. The prompt requires the analyst to say "the data can't answer" in the first sentence and offer the closest proxy. Correlations and assumptions are labelled as such.
- **Insight to action.** The `propose_task`, `propose_task_update` and `propose_campaign_update` tools render a confirmation card. Nothing is written until the user clicks Confirm. The confirmation is then fed back into the conversation so follow-up questions know about it.
- **Follow-ups.** The text history of the conversation (last 30 turns) is sent on every turn. Numbers are re-fetched, never reused, so changed data is picked up straight away.
- **Provider.**
  - On claude.ai, the page uses Claude through the artifact runtime's `sample` capability, with tools.
  - Hosted on Vercel, it uses Gemini (REST API, function calling) through the serverless relay `web/api/chat.js`. The API key stays on the server as an environment variable, so reviewers need no key. The relay limits each IP to 40 calls a minute and caps request size.
  - As a fallback, a user can paste their own Gemini key in Data & settings (kept only in their browser); it is used directly instead of the relay.
  - The model defaults to `gemini-2.5-flash`; change it with the `GEMINI_MODEL` environment variable.

### Suggested demo workflow (one complete loop)

1. Ask: "Which campaign should we cut, and why?" The analyst pulls campaign metrics and cites Paid Social's and Creator Partners' cost per visitor and 50% show rate.
2. Follow up: "What happens to visitors if we move half of Paid Social's spend to College Partnerships?" It runs `run_scenario` and labels β as an assumption.
3. Follow up: "Create a task for Arjun to cut Paid Social to retargeting by 1 March." A confirmation card appears; click Confirm and the task shows up on the Execution board.
4. Ask: "What was the age split of attendees?" It says the data has no demographics and offers the closest proxy (channel or college partnership mix).
5. Go to Execution › Activity log, add ₹10,000 of Paid Social spend, then ask again. Its ₹ per visitor updates.

### Persistence

- On claude.ai the page uses the artifact's shared database: edits, assumptions, the change log and tasks are stored as documents, with live updates across viewers.
- Hosted elsewhere, it falls back to the browser's localStorage, which survives reloads.
- "Reset data edits" in Data & settings restores the original source data, so testers always have it available.
- A CSV upload can replace any source table, for testing with changed data. This lasts for the session only.

## 8. Setup

**Option A: claude.ai.** Open the artifact link and sign in. The page asks once for permission to use Claude.

**Option B: Vercel (public link, no sign-in, chatbot works for everyone).** There is no build step.

1. Get a free Gemini API key at https://aistudio.google.com (Get API key).
2. `npm i -g vercel`, then `cd web && vercel deploy --prod` (accept the defaults; the project root is `web/`).
3. In Vercel › Project › Settings › Environment Variables, add `GEMINI_API_KEY` (and optionally `GEMINI_MODEL`), then run `vercel deploy --prod` again so the function picks it up.
4. Check `https://<your-app>.vercel.app/api/chat` returns `{"ok":true,"configured":true,…}`.

```
web/index.html  web/engine.js  web/app.js  web/ai.js  web/seed.json  web/api/chat.js
```

Other static hosts (Netlify, GitHub Pages) serve the dashboard but not the relay; there each user would paste their own key.

**Locally:**

```
cd web && python3 -m http.server 8000
```

then open http://localhost:8000.

**Re-creating the analysis:**

```
pip install pandas openpyxl
python3 app/build_db.py source/attendee.xlsx growth.db     # cleaned SQLite
python3 app/model.py                                        # slide-1 scenarios -> model_out.json
python3 app/export_seed.py source/attendee.xlsx web/seed.json
```

## 9. Testing done

- **Parity.** The JS engine gives the same results as the Python/SQL metrics at three snapshots (14 March, 11 April, 20 April): identified, registered, visitors, spend, and every campaign's funnel. The scenario model matches (base 2,691).
- **Headless browser run (Playwright/Chromium).**
  - All five tabs render with no script errors.
  - Tool functions return the expected values: 2,050 visitors; ₹274 per visitor for Paid Social; ₹59,000 of Creator spend; a 6.82% calculation; and an out-of-range date is rejected.
  - Adding a ₹10,000 activity row raised net spend from ₹2,74,000 to ₹2,84,000.
  - Edits and tasks persisted across a reload.
- **AI loop with a mocked relay:** the page detected the relay, sent the system rules and tool declarations, executed `get_campaign_metrics` (returned Paid Social, ₹274/visitor) and `propose_task`, and the task was created only after clicking Confirm.
- **Relay unit test (mocked upstream):** health check, key sent in a header (not the URL), bad JSON rejected (400), rate limit (429).
- **Not testable from the build environment:** live model calls (Claude `sample` and Gemini). Before submitting, run the demo workflow in section 7 on the live link.

## 10. Known limitations

- The data is synthetic and covers a single edition. Show-rate and pace benchmarks therefore come from the same event they are applied to. Before-event projections use an editable assumption (75%) instead of 2025's observed rate.
- Attribution is first-touch and observational. Neither the flags nor the model prove causation.
- The β and lift values in the model are assumptions. The sliders let you test how sensitive the result is to them.
- CSV table replacement lasts for the session only, because full tables are too large for the per-document storage limit. Saved edits go through the activity log and campaign editor.
- On claude.ai, viewers need a Contributor (or higher) sharing level to save to the shared copy. Viewers without write access automatically save their changes in their own browser instead.
- The relay's rate limit is per server instance (in memory), not global. A pasted personal key is kept in that browser's localStorage.
- The chat history is not persisted between visits; tasks, edits and the change log are.

## 11. Tools used

- **Python 3** (pandas, SQLite) for cleaning, metrics and the model.
- **Plain HTML/CSS/JS** for the app, with no framework and no external libraries. Charts are hand-drawn SVG.
- **Claude (Anthropic)**, used to help build the analysis, deck and code. Everything was re-run and checked as described in section 9.
- **claude.ai artifacts** for hosting, the shared database and in-page Claude (`sample` capability).
- **Gemini API** as the optional AI provider when hosted elsewhere.
- **Playwright** for headless testing.
- The deck was built with Claude's Slides (exportable to PDF or PPTX).

No templates or third-party code were reused.
