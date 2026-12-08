// PetroCore ERP — AI report service (Supabase Edge Function).
// Checks the ERP session, enforces the role's department access, builds the facts and asks the AI to write the report.
import { facts, canReport, DEPT_NAMES } from "./facts.js";

const env = (k) => ((globalThis.Deno ? globalThis.Deno.env.get(k) : globalThis.process && process.env[k]) || "").trim();
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const SB_URL = () => env("ERP_SUPABASE_URL") || env("SUPABASE_URL") || "https://espyysfjxypmrqfusnth.supabase.co";
const SB_KEY = () => env("ERP_PUBLIC_KEY") || "sb_publishable_5TFnC3FYIjl-I_GD-EI6BA_N3wpuVmb";

const SYSTEM = `You are PetroCore AI, the analytics assistant built into PetroCore ERP, the ERP of a downstream oil & gas company that refines and sells gasoline, diesel and motor oil.
You write a short management report about one department (or the whole company), read by a senior operations director.
Rules:
- Use ONLY the JSON facts you are given. Never invent numbers, names, customers or documents. Copy figures exactly; you may compute simple totals or percentages from them.
- Name the documents involved by their IDs (SO-, PRD-, PO-, INV-, BILL-, LV-) when it helps.
- "signals" are rule-based flags raised by the ERP. Confirm them, put them in order of business impact and add anything important they miss (cash, customers, plant safety, supply risk, controls).
- Be specific and practical, like an experienced operations controller. Plain business English, short sentences, no hype, no emojis, no markdown.
Return ONLY one JSON object, nothing before or after it, with exactly this shape:
{"headline": "max 14 words", "summary": "2-3 sentences", "highlights": ["2-3 short points about what is going well or the key facts"], "risks": [{"level": "High|Medium|Low", "text": "..."}], "actions": [{"owner": "a role, e.g. Accountant or General Manager", "text": "...", "when": "Now|This week|This month"}], "outlook": "one sentence"}
At most 4 risks and 4 actions, most important first.`;

const userPrompt = (F) => `Write the ${F.meta.department} report for ${F.meta.today}.\nERP facts (JSON):\n${JSON.stringify(F)}`;

class ModelError extends Error { }
async function post(url, headers, body) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(40000) });
  const t = await r.text();
  if (!r.ok) {
    const msg = `${r.status} ${t.slice(0, 240)}`;
    // a missing / retired / busy model: try the next one in the list
    if (r.status === 404 || r.status === 429 || r.status === 503 || (r.status === 400 && /model/i.test(t))) throw new ModelError(msg);
    throw new Error(msg);
  }
  return JSON.parse(t);
}
async function firstWorking(models, run) {
  let last;
  for (const m of models) { try { return { model: m, text: await run(m) }; } catch (e) { last = e; if (!(e instanceof ModelError)) throw e; } }
  throw last || new Error("no model");
}

async function callAI(key, system, user) {
  const pref = env("AI_MODEL"); const list = (d) => (pref ? [pref, ...d] : d);
  if (key.startsWith("sk-ant-")) {
    const r = await firstWorking(list(["claude-haiku-5-5", "claude-sonnet-5-5", "claude-haiku-4-5"]), async (model) => {
      const d = await post("https://api.anthropic.com/v1/messages", { "x-api-key": key, "anthropic-version": "2023-06-01" }, { model, max_tokens: 1500, temperature: 0.3, system, messages: [{ role: "user", content: user }] });
      return (d.content || []).map((c) => c.text || "").join("");
    });
    return { provider: "Anthropic Claude", ...r };
  }
  if (key.startsWith("AIza")) {
    const r = await firstWorking(list(["gemini-flash-latest", "gemini-2.5-flash", "gemini-flash-lite-latest"]), async (model) => {
      const d = await post(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { "x-goog-api-key": key }, { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts: [{ text: user }] }], generationConfig: { temperature: 0.3, responseMimeType: "application/json" } });
      return ((d.candidates || [])[0]?.content?.parts || []).map((p) => p.text || "").join("");
    });
    return { provider: "Google Gemini", ...r };
  }
  // OpenAI-compatible APIs
  const oa = key.startsWith("gsk_") ? { provider: "Groq", url: "https://api.groq.com/openai/v1/chat/completions", models: ["openai/gpt-oss-120b", "llama-3.3-70b-versatile", "openai/gpt-oss-20b", "llama-3.1-8b-instant"] }
    : key.startsWith("sk-or-") ? { provider: "OpenRouter", url: "https://openrouter.ai/api/v1/chat/completions", models: ["openai/gpt-oss-120b:free", "meta-llama/llama-3.3-70b-instruct:free", "openrouter/auto"] }
    : { provider: "OpenAI", url: "https://api.openai.com/v1/chat/completions", models: ["gpt-5-mini", "gpt-4.1-mini", "gpt-4o-mini"] };
  const r = await firstWorking(list(oa.models), async (model) => {
    const body = { model, temperature: 0.3, messages: [{ role: "system", content: system }, { role: "user", content: user }], response_format: { type: "json_object" } };
    if (/gpt-oss/.test(model)) { body.reasoning_effort = "low"; body.max_completion_tokens = 4000; } else if (!/^gpt-5/.test(model)) body.max_tokens = 1500;
    if (/^gpt-5/.test(model)) delete body.temperature;
    const d = await post(oa.url, { Authorization: `Bearer ${key}` }, body);
    return d.choices?.[0]?.message?.content || "";
  });
  return { provider: oa.provider, ...r };
}

const str = (x, n) => String(x == null ? "" : x).replace(/\s+/g, " ").trim().slice(0, n);
export function parseReport(text) {
  if (!text) return null;
  let t = String(text).replace(/```(json)?/gi, "");
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  let o; try { o = JSON.parse(t.slice(a, b + 1)); } catch (e) { return null; }
  if (!o || !o.headline || !o.summary) return null;
  const lvl = (l) => (/high/i.test(l) ? "High" : /low/i.test(l) ? "Low" : "Medium");
  const when = (w) => (/now|today|immediate/i.test(w) ? "Now" : /month/i.test(w) ? "This month" : "This week");
  return {
    headline: str(o.headline, 140), summary: str(o.summary, 700),
    highlights: (Array.isArray(o.highlights) ? o.highlights : []).slice(0, 3).map((h) => str(typeof h === "string" ? h : h.text, 220)).filter(Boolean),
    risks: (Array.isArray(o.risks) ? o.risks : []).slice(0, 4).map((r) => (typeof r === "string" ? { level: "Medium", text: str(r, 260) } : { level: lvl(r.level), text: str(r.text, 260) })).filter((r) => r.text),
    actions: (Array.isArray(o.actions) ? o.actions : []).slice(0, 4).map((x) => (typeof x === "string" ? { owner: "", text: str(x, 260), when: "This week" } : { owner: str(x.owner, 60), text: str(x.text, 260), when: when(x.when) })).filter((x) => x.text),
    outlook: str(o.outlook, 300),
  };
}

export async function handle(req) {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, reason: "method" }, 405);
  let body; try { body = await req.json(); } catch (e) { return json({ ok: false, reason: "bad_request" }, 400); }
  const token = body && body.token, dept = body && body.dept;
  if (!DEPT_NAMES[dept] || dept === "mgmt" || typeof token !== "string" || !/^[0-9a-f-]{36}$/i.test(token)) return json({ ok: false, reason: "bad_request" }, 400);

  let c;
  try {
    const r = await fetch(`${SB_URL()}/rest/v1/rpc/erp_ai_check`, { method: "POST", headers: { apikey: SB_KEY(), Authorization: `Bearer ${SB_KEY()}`, "Content-Type": "application/json" }, body: JSON.stringify({ p_token: token }), signal: AbortSignal.timeout(10000) });
    c = await r.json();
  } catch (e) { return json({ ok: false, reason: "server", detail: str(e.message, 200) }, 502); }
  if (!c || !c.ok) return json({ ok: false, reason: (c && c.reason) || "session" }, c && c.reason === "limit" ? 429 : 401);
  if (!canReport(c.role, dept)) return json({ ok: false, reason: "forbidden" }, 403);
  if (!c.state) return json({ ok: false, reason: "no_data" });

  const F = facts(c.state, dept);
  const key = env("AI_API_KEY");
  if (!key) return json({ ok: false, reason: "no_key" });
  try {
    const ai = await callAI(key, SYSTEM, userPrompt(F));
    const report = parseReport(ai.text);
    if (!report) return json({ ok: false, reason: "bad_ai_output", provider: ai.provider, model: ai.model });
    return json({ ok: true, source: "ai", provider: ai.provider, model: ai.model, report, generatedAt: new Date().toISOString() });
  } catch (e) {
    return json({ ok: false, reason: "ai_error", detail: str(e.message, 300) });
  }
}
