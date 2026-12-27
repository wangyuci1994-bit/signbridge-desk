// SignBridge Desk server: static frontend + thin proxy to the Sign-Speak API.
// Run: SIGN_SPEAK_API_KEY=s8k_sk_... node server.mjs   (no key => DEMO mode)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SignSpeakClient, SignSpeakError } from "./lib/signspeak.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(__dirname, "public");
const PORT = Number(process.env.PORT || 8787);
const MAX_UPLOAD = 40 * 1024 * 1024;

// Load ./.env.local or ../.env.local for local runs (never committed).
for (const f of [path.join(__dirname, ".env.local"), path.join(__dirname, "..", ".env.local")]) {
  try {
    for (const line of fs.readFileSync(f, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch {}
}

// Per-IP and global hourly rate limits protect the hackathon API credit.
const LIMIT_PER_IP = Number(process.env.RATE_LIMIT_PER_IP_HOUR || 20);
const LIMIT_GLOBAL = Number(process.env.RATE_LIMIT_GLOBAL_HOUR || 300);
const WINDOW_MS = 60 * 60 * 1000;
const ipHits = new Map();
let globalHits = [];
function clientIp(req) {
  const xff = String(req.headers["x-forwarded-for"] || "").split(",").map((s) => s.trim()).filter(Boolean);
  return xff.length ? xff[xff.length - 1] : req.socket.remoteAddress || "unknown";
}
function checkLimit(req) {
  const now = Date.now();
  globalHits = globalHits.filter((t) => now - t < WINDOW_MS);
  const ip = clientIp(req);
  const hits = (ipHits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  if (ipHits.size > 5000) for (const [k, v] of ipHits) if (!v.length || now - v[v.length - 1] > WINDOW_MS) ipHits.delete(k);
  if (hits.length >= LIMIT_PER_IP || globalHits.length >= LIMIT_GLOBAL) {
    ipHits.set(ip, hits);
    const oldest = hits.length >= LIMIT_PER_IP ? hits[0] : globalHits[0];
    return { ok: false, retryAfter: Math.max(1, Math.ceil((WINDOW_MS - (now - oldest)) / 1000)) };
  }
  hits.push(now); globalHits.push(now); ipHits.set(ip, hits);
  return { ok: true, remaining: LIMIT_PER_IP - hits.length };
}
const METERED = new Set(["/api/translate-sign", "/api/transcribe", "/api/generate-sign", "/api/speech", "/api/realtime-secret"]);

const client = new SignSpeakClient({
  apiKey: process.env.SIGN_SPEAK_API_KEY || "",
  baseUrl: process.env.SIGN_SPEAK_BASE_URL || "https://api.sign-speak.com/v1",
  pollMs: Number(process.env.SIGN_SPEAK_POLL_MS || 1500),
});

const DEMO_PHRASES = [
  "Hello, I have an appointment at ten thirty.",
  "I need to pick up my prescription.",
  "I am allergic to penicillin.",
  "Can you write that down for me, please?",
  "Where is the waiting room?",
  "Thank you for your help.",
];

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".webm": "video/webm", ".mp4": "video/mp4", ".ico": "image/x-icon" };

function sendJson(res, status, obj) {
  const b = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": b.length, "Cache-Control": "no-store" });
  res.end(b);
}

async function readBody(req, limit = MAX_UPLOAD) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error("Upload too large"), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const b = await readBody(req, 1024 * 1024);
  try { return JSON.parse(b.toString("utf8") || "{}"); } catch { throw Object.assign(new Error("Invalid JSON"), { status: 400 }); }
}

async function readUpload(req) {
  const b = await readBody(req);
  const request = new Request("http://local/", { method: "POST", headers: { "content-type": req.headers["content-type"] || "" }, body: b });
  const form = await request.formData();
  const file = form.get("file");
  if (!file || typeof file === "string") throw Object.assign(new Error("Missing file"), { status: 400 });
  return { buffer: Buffer.from(await file.arrayBuffer()), filename: file.name || "upload.webm", mimeType: file.type || "application/octet-stream", hint: form.get("hint") || undefined, model: form.get("model") || undefined };
}

function demoPick(seed) {
  let h = 0;
  for (const ch of String(seed)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return DEMO_PHRASES[h % DEMO_PHRASES.length];
}

function demoAvatarSvg(text) {
  const safe = String(text).replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));
  const words = safe.split(/\s+/);
  const lines = [];
  let cur = "";
  for (const w of words) { if ((cur + " " + w).trim().length > 34) { lines.push(cur.trim()); cur = w; } else cur += " " + w; }
  if (cur.trim()) lines.push(cur.trim());
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 480" role="img" aria-label="Demo placeholder for signing avatar">
  <rect width="640" height="480" fill="#0f2a3f"/>
  <circle cx="320" cy="150" r="62" fill="#f2c9a0"/>
  <path d="M200 420c10-110 60-160 120-160s110 50 120 160z" fill="#3aa6a0"/>
  <circle cx="200" cy="250" r="26" fill="#f2c9a0"><animate attributeName="cy" values="250;200;250;290;250" dur="2.4s" repeatCount="indefinite"/></circle>
  <circle cx="440" cy="250" r="26" fill="#f2c9a0"><animate attributeName="cy" values="250;290;230;250;250" dur="2.4s" repeatCount="indefinite"/></circle>
  <rect x="16" y="16" width="150" height="34" rx="8" fill="#f5b700"/>
  <text x="91" y="40" font-family="sans-serif" font-size="20" font-weight="700" text-anchor="middle" fill="#1b1b1b">DEMO MODE</text>
  <rect x="30" y="380" width="580" height="${28 + lines.length * 28}" rx="10" fill="#000" opacity="0.65"/>
  ${lines.map((l, i) => `<text x="320" y="${414 + i * 28}" font-family="sans-serif" font-size="22" text-anchor="middle" fill="#fff">${l}</text>`).join("")}
</svg>`;
}

async function handleApi(req, res, url) {
  const p = url.pathname;
  if ((p === "/api/status" || p === "/healthz") && req.method === "GET") {
    return sendJson(res, 200, { ok: true, mode: client.live ? "live" : "demo", realtime: client.live, version: "0.2.0", limitPerIpHour: LIMIT_PER_IP });
  }

  let live = client.live;
  if (req.method === "POST" && METERED.has(p) && live) {
    const lim = checkLimit(req);
    if (!lim.ok) {
      res.setHeader("Retry-After", String(lim.retryAfter));
      return sendJson(res, 429, { error: "Hourly limit for live Sign-Speak calls reached. You can keep exploring in Demo mode.", code: "rate_limited", demoAvailable: true, retryAfter: lim.retryAfter });
    }
    res.setHeader("X-RateLimit-Remaining", String(lim.remaining));
  }
  if (url.searchParams.get("demo") === "1" || req.headers["x-signbridge-demo"] === "1") live = false;

  if (p === "/api/translate-sign" && req.method === "POST") {
    const up = await readUpload(req);
    if (!live) {
      await new Promise((r) => setTimeout(r, 600));
      const text = demoPick(up.buffer.length + up.filename);
      return sendJson(res, 200, { mode: "demo", text, segments: [{ id: "demo_seg_1", start: 0, end: 3.2, text }], confidence: null, model: "demo" });
    }
    const out = await client.translateSign({ ...up, model: up.model || "iris.5.glance" });
    return sendJson(res, 200, { mode: "live", ...out });
  }

  if (p === "/api/transcribe" && req.method === "POST") {
    const up = await readUpload(req);
    if (!live) return sendJson(res, 200, { mode: "demo", text: "Please have a seat, the doctor will see you shortly.", segments: [] });
    const out = await client.transcribeAudio(up);
    return sendJson(res, 200, { mode: "live", ...out });
  }

  if (p === "/api/generate-sign" && req.method === "POST") {
    const { text, avatar } = await readJson(req);
    if (!text || !String(text).trim()) return sendJson(res, 400, { error: "Text is required" });
    if (String(text).length > 500) return sendJson(res, 400, { error: "Text too long (max 500 characters)" });
    if (!live) {
      const svg = Buffer.from(demoAvatarSvg(String(text).trim()));
      res.writeHead(200, { "Content-Type": "image/svg+xml", "X-SignBridge-Mode": "demo", "Cache-Control": "no-store" });
      return res.end(svg);
    }
    const out = await client.generateSign({ text: String(text).trim(), avatar: avatar || "default-female" });
    res.writeHead(200, { "Content-Type": out.mime, "X-SignBridge-Mode": "live", "Cache-Control": "no-store" });
    return res.end(out.bytes);
  }

  if (p === "/api/speech" && req.method === "POST") {
    const { text, voice } = await readJson(req);
    if (!text || !String(text).trim()) return sendJson(res, 400, { error: "Text is required" });
    if (!live) return sendJson(res, 200, { mode: "demo", fallback: "browser-speech" });
    const out = await client.speak({ text: String(text).trim().slice(0, 4000), voice });
    res.writeHead(200, { "Content-Type": out.mime, "X-SignBridge-Mode": "live", "Cache-Control": "no-store" });
    return res.end(out.bytes);
  }

  if (p === "/api/realtime-secret" && req.method === "POST") {
    const body = await readJson(req);
    if (!live) return sendJson(res, 409, { error: "Realtime needs a Sign-Speak API key", mode: "demo" });
    const modalities = Array.isArray(body.modalities) && body.modalities.length ? body.modalities.filter((m) => ["slr", "asr", "slg"].includes(m)) : ["slr"];
    const s = await client.realtimeSecret({ modalities, model: body.model || "iris.5.glance", continuous: Boolean(body.continuous), avatar: body.avatar });
    return sendJson(res, 200, { client_secret: s.client_secret, ice_servers: s.ice_servers || [], session: s.session });
  }

  if (p === "/api/translate-text" && req.method === "POST") {
    const { text, target } = await readJson(req);
    if (!text || !String(text).trim()) return sendJson(res, 400, { error: "Text is required" });
    const tgt = String(target || "zh-TW").slice(0, 7);
    if (!client.live) return sendJson(res, 200, { mode: "demo", text: String(text), target_language: tgt });
    const out = await client.translateText({ text: String(text).slice(0, 2000), target: tgt });
    return sendJson(res, 200, { mode: "live", ...out });
  }

  if (p === "/api/feedback" && req.method === "POST") {
    const body = await readJson(req);
    if (!body.segment_id) return sendJson(res, 400, { error: "segment_id is required" });
    if (!live || String(body.segment_id).startsWith("demo_")) return sendJson(res, 200, { mode: "demo", ok: true });
    const out = await client.feedback({ segmentId: body.segment_id, rating: body.rating, correction: body.correction, comment: body.comment });
    return sendJson(res, 200, { mode: "live", ok: true, result: out });
  }

  return sendJson(res, 404, { error: "Not found" });
}

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === "/") rel = "/index.html";
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { "Content-Type": "text/plain" }); return res.end("Not found"); }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
    res.end(data);
  });
}

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  try {
    if (url.pathname.startsWith("/api/") || url.pathname === "/healthz") return await handleApi(req, res, url);
    return serveStatic(req, res, url);
  } catch (e) {
    const status = e instanceof SignSpeakError ? (e.status >= 400 && e.status < 600 ? e.status : 502) : e.status || 500;
    if (!(e instanceof SignSpeakError) && !e.status) console.error(e);
    return sendJson(res, status, { error: e.message, code: e.code || undefined });
  }
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(PORT, () => console.log(`SignBridge Desk on http://localhost:${PORT} (${client.live ? "LIVE Sign-Speak" : "DEMO"} mode)`));
}
