// Sign-Speak API v1 client (server-side only; secret key never leaves the server).
// Docs: https://docs.sign-speak.com/

export class SignSpeakError extends Error {
  constructor(message, status, code, param) {
    super(message);
    this.name = "SignSpeakError";
    this.status = status;
    this.code = code;
    this.param = param;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class SignSpeakClient {
  constructor({ apiKey, baseUrl = "https://api.sign-speak.com/v1", fetchImpl = fetch, pollMs = 1500, timeoutMs = 180000 } = {}) {
    this.apiKey = apiKey || "";
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.fetch = fetchImpl;
    this.pollMs = pollMs;
    this.timeoutMs = timeoutMs;
  }

  get live() { return Boolean(this.apiKey); }

  async request(path, { method = "GET", json, body, headers = {}, raw = false } = {}) {
    const h = { Authorization: `Bearer ${this.apiKey}`, ...headers };
    let payload = body;
    if (json !== undefined) {
      h["Content-Type"] = "application/json";
      payload = JSON.stringify(json);
    }
    const res = await this.fetch(this.baseUrl + path, { method, headers: h, body: payload });
    if (!res.ok) {
      let err = {};
      try { err = (await res.json()).error || {}; } catch {}
      throw new SignSpeakError(err.message || `Sign-Speak HTTP ${res.status}`, res.status, err.code || "http_error", err.param);
    }
    if (raw) return res;
    const ct = res.headers.get("content-type") || "";
    if (ct.includes("application/json")) return res.json();
    return res;
  }

  // Upload media. The "purpose" part must come before "file".
  async uploadFile(buffer, filename, mimeType) {
    const fd = new FormData();
    fd.append("purpose", "input");
    fd.append("file", new Blob([buffer], { type: mimeType || "application/octet-stream" }), filename || "upload.bin");
    return this.request("/files", { method: "POST", body: fd });
  }

  async getFile(id) { return this.request(`/files/${encodeURIComponent(id)}`); }

  async deleteFile(id) {
    try { await this.request(`/files/${encodeURIComponent(id)}`, { method: "DELETE" }); } catch {}
  }

  async waitForFile(id) {
    const end = Date.now() + this.timeoutMs;
    for (;;) {
      const f = await this.getFile(id);
      if (f.status === "ready") return f;
      if (f.status === "rejected") throw new SignSpeakError(f.error?.message || "File rejected", 422, f.error?.code || "file_rejected");
      if (Date.now() > end) throw new SignSpeakError("Timed out waiting for file processing", 504, "timeout");
      await sleep(this.pollMs);
    }
  }

  async waitForJob(path, id) {
    const end = Date.now() + this.timeoutMs;
    for (;;) {
      const j = await this.request(`${path}/${encodeURIComponent(id)}`);
      if (j.status === "completed") return j;
      if (j.status === "failed" || j.status === "canceled") {
        throw new SignSpeakError(j.error?.message || `Job ${j.status}`, 502, j.error?.code || j.status);
      }
      if (Date.now() > end) throw new SignSpeakError("Timed out waiting for result", 504, "timeout");
      await sleep(this.pollMs);
    }
  }

  // ASL video -> English text
  async translateSign({ buffer, filename, mimeType, model = "iris.5.glance", hint }) {
    const file = await this.uploadFile(buffer, filename, mimeType);
    try {
      await this.waitForFile(file.id);
      const body = { model, input: { file_id: file.id }, response_format: "json" };
      if (hint) body.hint = hint;
      const job = await this.request("/sign/translations", {
        method: "POST", json: body, headers: { "Idempotency-Key": crypto.randomUUID() },
      });
      const done = await this.waitForJob("/sign/translations", job.id);
      return { id: done.id, text: done.text || "", segments: done.segments || [], confidence: done.confidence ?? null, model: done.model, usage: done.usage || null };
    } finally {
      await this.deleteFile(file.id);
    }
  }

  // English text -> signing avatar video. Returns the video bytes.
  async generateSign({ text, avatar = "default-female", model = "slg.3.md" }) {
    const body = { model, input: { text }, avatar };
    const job = await this.request("/sign/generations", { method: "POST", json: body, headers: { "Idempotency-Key": crypto.randomUUID() } });
    const done = await this.waitForJob("/sign/generations", job.id);
    if (!done.output?.url) throw new SignSpeakError("Generation finished without a video", 502, "no_output");
    const vid = await this.fetch(done.output.url);
    if (!vid.ok) throw new SignSpeakError("Could not download avatar video", 502, "download_failed");
    return { id: done.id, bytes: Buffer.from(await vid.arrayBuffer()), mime: ((vid.headers.get("content-type") || "").startsWith("video/") ? vid.headers.get("content-type") : "video/mp4"), segments: done.segments || [] };
  }

  // Speech audio -> text
  async transcribeAudio({ buffer, filename, mimeType, model = "asr.1" }) {
    const file = await this.uploadFile(buffer, filename, mimeType);
    try {
      await this.waitForFile(file.id);
      const job = await this.request("/audio/transcriptions", { method: "POST", json: { model, input: { file_id: file.id } }, headers: { "Idempotency-Key": crypto.randomUUID() } });
      const done = await this.waitForJob("/audio/transcriptions", job.id);
      return { id: done.id, text: done.text || "", segments: done.segments || [] };
    } finally {
      await this.deleteFile(file.id);
    }
  }

  // Text -> MP3 (synchronous)
  async speak({ text, voice = "default-female", model = "tts.1" }) {
    const res = await this.request("/audio/speech", { method: "POST", json: { model, input: text, voice }, raw: true });
    const ct = res.headers.get("content-type") || "";
    if (ct.includes("application/json")) {
      const j = await res.json();
      const url = j.output?.url || j.url;
      if (!url) throw new SignSpeakError("Speech response had no audio", 502, "no_output");
      const a = await this.fetch(url);
      return { bytes: Buffer.from(await a.arrayBuffer()), mime: a.headers.get("content-type") || "audio/mpeg" };
    }
    return { bytes: Buffer.from(await res.arrayBuffer()), mime: ct || "audio/mpeg" };
  }

  async translateText({ text, target }) {
    return this.request("/text/translations", { method: "POST", json: { text, target_language: target } });
  }

  async feedback({ segmentId, rating, correction, comment }) {
    const body = { segment_id: segmentId, rating: rating || (correction ? "bad" : "good") };
    if (correction) body.correction = correction;
    if (comment) body.comment = comment;
    return this.request("/feedback", { method: "POST", json: body });
  }

  // Short-lived secret for one browser WebRTC session.
  async realtimeSecret({ modalities = ["slr"], model = "iris.5.glance", continuous = false, avatar } = {}) {
    const session = { modalities };
    if (modalities.includes("slr")) session.slr = { model };
    if (modalities.includes("slg") && avatar) session.slg = { avatar };
    const headers = {};
    if (continuous) {
      session.slr = { ...(session.slr || {}), continuous: true, eagerness: "balanced" };
      headers["Sign-Speak-Beta"] = "slr-continuous";
    }
    return this.request("/realtime/client_secrets", { method: "POST", json: { expires_after_seconds: 300, session }, headers });
  }

  async models() { return this.request("/models"); }
}
