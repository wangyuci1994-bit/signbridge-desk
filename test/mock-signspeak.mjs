// Mock of the Sign-Speak v1 API for offline tests. Mimics auth, file upload order, async jobs.
import http from "node:http";

export function startMock(port = 0) {
  const files = new Map(); const jobs = new Map(); const calls = [];
  let n = 0;
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://mock");
    const p = url.pathname.replace(/^\/v1/, "");
    const auth = req.headers.authorization || "";
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const json = (s, o, h = {}) => { res.writeHead(s, { "Content-Type": "application/json", ...h }); res.end(JSON.stringify(o)); };
    if (p.startsWith("/mock-output/")) {
      if (p.endsWith(".mp4")) { res.writeHead(200, { "Content-Type": "video/mp4" }); return res.end(Buffer.from("FAKEMP4")); }
      res.writeHead(200, { "Content-Type": "audio/mpeg" }); return res.end(Buffer.from("FAKEMP3"));
    }
    if (auth !== "Bearer test_key") return json(401, { error: { type: "authentication_error", code: "invalid_api_key", message: "bad key" } });
    calls.push(req.method + " " + p);
    if (p === "/files" && req.method === "POST") {
      const ct = req.headers["content-type"] || "";
      const boundary = ct.split("boundary=")[1];
      const text = body.toString("latin1");
      const iPurpose = text.indexOf('name="purpose"'); const iFile = text.indexOf('name="file"');
      if (!boundary || iPurpose < 0 || iFile < 0 || iPurpose > iFile) return json(400, { error: { code: "invalid_multipart", message: "purpose must come before file" } });
      const id = "file_" + (++n);
      files.set(id, { polls: 0 });
      return json(200, { id, object: "file", status: "processing", purpose: "input", bytes: body.length, created_at: 0 });
    }
    let m = p.match(/^\/files\/([^/]+)$/);
    if (m && req.method === "GET") {
      const f = files.get(m[1]); if (!f) return json(404, { error: { code: "not_found", message: "no file" } });
      f.polls++;
      return json(200, { id: m[1], object: "file", status: f.polls >= 2 ? "ready" : "processing", purpose: "input", bytes: 1, created_at: 0 });
    }
    if (m && req.method === "DELETE") { files.delete(m[1]); return json(200, { id: m[1], deleted: true }); }

    const mk = (prefix, kind, extra) => { const id = prefix + (++n); jobs.set(id, { polls: 0, kind, extra }); return { id, object: kind, status: "queued", created_at: 0, ...extra }; };
    if (p === "/sign/translations" && req.method === "POST") {
      const b = JSON.parse(body); if (!b.input?.file_id || !files.has(b.input.file_id)) return json(404, { error: { code: "not_found", message: "file missing" } });
      return json(202, mk("slrtx_", "sign.translation", { model: b.model }));
    }
    if (p === "/sign/generations" && req.method === "POST") {
      const b = JSON.parse(body); if (!b.model) return json(400, { error: { code: "invalid_parameter", message: "missing field model" } }); return json(202, mk("slgen_", "sign.generation", { model: b.model, text: b.input.text, avatar: b.avatar }));
    }
    if (p === "/audio/transcriptions" && req.method === "POST") { if (!JSON.parse(body).model) return json(400, { error: { code: "invalid_parameter", message: "missing field model" } }); return json(202, mk("atr_", "audio.transcription", { model: "asr.1" })); }
    m = p.match(/^\/(sign\/translations|sign\/generations|audio\/transcriptions)\/([^/]+)$/);
    if (m && req.method === "GET") {
      const j = jobs.get(m[2]); if (!j) return json(404, { error: { code: "not_found", message: "no job" } });
      j.polls++;
      const base = { id: m[2], object: j.kind, status: j.polls >= 2 ? "completed" : "in_progress", created_at: 0, model: j.extra.model };
      if (j.polls < 2) return json(200, base);
      if (j.kind === "sign.translation") return json(200, { ...base, text: "I need to pick up my prescription.", segments: [{ id: "seg_1", start: 0.2, end: 2.8, text: "I need to pick up my prescription." }], confidence: 0.81 });
      if (j.kind === "audio.transcription") return json(200, { ...base, text: "Your prescription is ready.", segments: [] });
      return json(200, { ...base, avatar: j.extra.avatar, output: { file_id: "out_1", url: `http://127.0.0.1:${srv.address().port}/v1/mock-output/a.mp4`, expires_at: 0 }, segments: [] });
    }
    if (p === "/audio/speech" && req.method === "POST") { if (!JSON.parse(body).model) return json(400, { error: { code: "invalid_parameter", message: "missing field model" } }); res.writeHead(200, { "Content-Type": "audio/mpeg" }); return res.end(Buffer.from("FAKEMP3")); }
    if (p === "/text/translations" && req.method === "POST") { const b = JSON.parse(body); return json(200, { object: "text.translation", text: "ni hao", source_language: "en", target_language: b.target_language }); }
    if (p === "/feedback" && req.method === "POST") { const b = JSON.parse(body); if (!b.segment_id || !["good", "bad"].includes(b.rating)) return json(400, { error: { code: "invalid_parameter", message: "rating required" } }); return json(200, { object: "feedback", ok: true }); }
    if (p === "/realtime/client_secrets" && req.method === "POST") { const b = JSON.parse(body); return json(200, { id: "cs_1", object: "realtime.client_secret", client_secret: { value: "s8k_cs_test", expires_at: 0 }, session: b.session, ice_servers: [], beta: req.headers["sign-speak-beta"] || null }); }
    return json(404, { error: { code: "not_found", message: p } });
  });
  return new Promise((resolve) => srv.listen(port, "127.0.0.1", () => resolve({ srv, calls, files, port: srv.address().port })));
}
