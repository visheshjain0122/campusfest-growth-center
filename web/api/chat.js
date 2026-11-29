// Vercel serverless relay for the AI analyst: keeps the Gemini key on the server.
// Env vars (Vercel › Project › Settings › Environment Variables):
//   GEMINI_API_KEY  (required)   GEMINI_MODEL (optional, default gemini-2.5-flash)
// GET  /api/chat -> { ok, configured, model }   (health check used by the page)
// POST /api/chat -> Gemini generateContent response for { systemInstruction, contents, tools, generationConfig }

const MAX_BODY = 400 * 1024;          // bytes
const WINDOW_MS = 60 * 1000, MAX_CALLS = 40; // per IP per minute, per warm instance
const hits = new Map();

function limited(ip) {
  const now = Date.now(), a = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  a.push(now); hits.set(ip, a);
  return a.length > MAX_CALLS;
}

module.exports = async (req, res) => {
  const key = process.env.GEMINI_API_KEY, model = process.env.GEMINI_MODEL || "gemini-3.8-flash";
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET") return res.status(200).json({ ok: true, configured: !!key, model });
  if (req.method !== "POST") return res.status(405).json({ error: { message: "Use POST" } });
  if (!key) return res.status(500).json({ error: { message: "GEMINI_API_KEY is not set on the server" } });

  const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
  if (limited(ip)) return res.status(429).json({ error: { message: "Too many requests; wait a minute" } });

  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { return res.status(400).json({ error: { message: "Invalid JSON" } }); } }
  if (!body || !Array.isArray(body.contents)) return res.status(400).json({ error: { message: "contents[] required" } });
  const payload = { systemInstruction: body.systemInstruction, contents: body.contents, tools: body.tools, generationConfig: body.generationConfig };
  const text = JSON.stringify(payload);
  if (text.length > MAX_BODY) return res.status(413).json({ error: { message: "Conversation too long; clear the chat" } });

  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key }, body: text,
    });
    const j = await r.json();
    return res.status(r.status).json(j);
  } catch (e) {
    return res.status(502).json({ error: { message: "Upstream error: " + e.message } });
  }
};

module.exports.config = { maxDuration: 60 };
