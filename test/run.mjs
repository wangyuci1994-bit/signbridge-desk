import { startMock } from "./mock-signspeak.mjs";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const mock = await startMock();
const base = `http://127.0.0.1:${mock.port}/v1`;

function startApp(port, env) {
  const child = spawn(process.execPath, [path.join(dir, "..", "server.mjs")], { env: { ...process.env, PORT: String(port), SIGN_SPEAK_POLL_MS: "50", ...env }, stdio: ["ignore", "pipe", "inherit"] });
  return new Promise((resolve) => child.stdout.on("data", () => resolve(child)));
}
const live = await startApp(18791, { SIGN_SPEAK_API_KEY: "test_key", SIGN_SPEAK_BASE_URL: base });
const demo = await startApp(18792, { SIGN_SPEAK_API_KEY: "" });
const L = "http://127.0.0.1:18791", D = "http://127.0.0.1:18792";
let passed = 0;
const ok = (name) => { passed++; console.log("PASS", name); };

try {
  let r = await fetch(L + "/api/status"); assert.equal((await r.json()).mode, "live"); ok("live status");
  r = await fetch(D + "/api/status"); assert.equal((await r.json()).mode, "demo"); ok("demo status");
  r = await fetch(L + "/"); assert.equal(r.status, 200); assert.match(await r.text(), /SignBridge Desk/); ok("index served");

  const fd = () => { const f = new FormData(); f.append("file", new Blob([Buffer.from("fake video bytes")], { type: "video/webm" }), "clip.webm"); return f; };
  r = await fetch(L + "/api/translate-sign", { method: "POST", body: fd() });
  let j = await r.json(); assert.equal(r.status, 200, JSON.stringify(j)); assert.equal(j.text, "I need to pick up my prescription."); assert.equal(j.segments[0].id, "seg_1"); ok("live ASL translation (upload, poll file, job, poll result)");
  assert.equal(mock.files.size, 0, "uploaded file deleted after use"); ok("privacy: uploaded file deleted");

  r = await fetch(D + "/api/translate-sign", { method: "POST", body: fd() });
  j = await r.json(); assert.equal(j.mode, "demo"); assert.ok(j.text.length > 0); ok("demo ASL translation");

  r = await fetch(L + "/api/transcribe", { method: "POST", body: fd() });
  j = await r.json(); assert.equal(j.text, "Your prescription is ready."); ok("live speech transcription");

  r = await fetch(L + "/api/generate-sign", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Please have a seat." }) });
  assert.equal(r.status, 200); assert.match(r.headers.get("content-type"), /video\/mp4/); assert.equal(Buffer.from(await r.arrayBuffer()).toString(), "FAKEMP4"); ok("live avatar generation");
  r = await fetch(D + "/api/generate-sign", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Please have a seat." }) });
  assert.match(r.headers.get("content-type"), /svg/); assert.match(await r.text(), /DEMO MODE/); ok("demo avatar placeholder");
  r = await fetch(L + "/api/generate-sign", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "" }) });
  assert.equal(r.status, 400); ok("empty text rejected");

  r = await fetch(L + "/api/speech", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Hello" }) });
  assert.match(r.headers.get("content-type"), /audio/); ok("live text to speech");
  r = await fetch(D + "/api/speech", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Hello" }) });
  assert.equal((await r.json()).fallback, "browser-speech"); ok("demo speech fallback");

  r = await fetch(L + "/api/realtime-secret", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ continuous: true }) });
  j = await r.json(); assert.equal(j.client_secret.value, "s8k_cs_test"); assert.equal(j.session.slr.continuous, true); ok("realtime client secret (continuous)");
  r = await fetch(D + "/api/realtime-secret", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(r.status, 409); ok("demo realtime refused cleanly");

  r = await fetch(L + "/api/feedback", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ segment_id: "seg_1", correction: "fixed" }) });
  assert.equal(r.status, 200); ok("feedback correction");

  r = await fetch(L + "/../server.mjs"); assert.ok(r.status === 404 || r.status === 403); ok("no path traversal");
  r = await fetch(L + "/api/translate-text", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Hello", target: "zh-TW" }) });
  assert.equal(r.status, 200); assert.equal((await r.json()).target_language, "zh-TW"); ok("text translation");
  r = await fetch(L + "/healthz"); assert.equal((await r.json()).ok, true); ok("health check");
  r = await fetch(L + "/api/generate-sign?demo=1", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Hi" }) });
  assert.match(r.headers.get("content-type"), /svg/); ok("forced demo on live server");

  const limited = await startApp(18795, { SIGN_SPEAK_API_KEY: "test_key", SIGN_SPEAK_BASE_URL: base, RATE_LIMIT_PER_IP_HOUR: "2" });
  try {
    const codes = [];
    for (let i = 0; i < 3; i++) {
      const rr = await fetch("http://127.0.0.1:18795/api/speech", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Hello" }) });
      codes.push(rr.status);
      if (rr.status === 429) { const b = await rr.json(); assert.equal(b.demoAvailable, true); assert.ok(rr.headers.get("retry-after")); }
    }
    assert.deepEqual(codes, [200, 200, 429]); ok("per-IP rate limit returns 429 with demo option");
  } finally { limited.kill(); }

  console.log(`\n${passed} checks passed`);
} catch (e) {
  console.error("FAIL", e); process.exitCode = 1;
} finally {
  live.kill(); demo.kill(); mock.srv.close();
}
