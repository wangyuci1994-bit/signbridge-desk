// SignBridge Desk frontend
(() => {
  const $ = (id) => document.getElementById(id);
  const state = { mode: "demo", stream: null, rt: null, liveSigning: false, recorder: null, chunks: [], lastSegments: [], log: [] };

  function setStatus(el, msg, err = false) { el.textContent = msg; el.classList.toggle("err", err); }

  function u(path) { return state.forceDemo ? path + (path.includes("?") ? "&" : "?") + "demo=1" : path; }
  function rateLimited(status, body) {
    if (status !== 429) return false;
    state.limited = true;
    $("demoSwitch").hidden = false;
    return true;
  }
  async function api(path, opts) {
    const r = await fetch(u(path), opts);
    const ct = r.headers.get("content-type") || "";
    if (!r.ok) { let m = "Request failed (" + r.status + ")"; try { m = (await r.json()).error || m; } catch {} rateLimited(r.status); throw new Error(m); }
    return ct.includes("application/json") ? r.json() : r;
  }

  // ---------- status ----------
  api("/api/status").then((s) => {
    state.mode = s.mode;
    const b = $("modeBadge");
    b.textContent = s.mode === "live" ? "Live · Sign-Speak API" : "Demo mode · simulated results";
    b.classList.add(s.mode);
    if (s.mode !== "live") setStatus($("signerStatus"), "Demo mode: recognition results are simulated until a Sign-Speak API key is configured. Live signing needs the key.");
  }).catch(() => setStatus($("signerStatus"), "Server unavailable", true));

  // ---------- preferences ----------
  $("contrastToggle").onchange = (e) => document.body.classList.toggle("contrast", e.target.checked);
  $("largeToggle").onchange = (e) => document.body.classList.toggle("large", e.target.checked);

  // ---------- conversation log ----------
  function addLog(side, text) {
    state.log.push({ side, text, at: new Date() });
    renderLog();
  }
  function renderLog() {
    const ol = $("logList");
    ol.innerHTML = "";
    if (!state.log.length) { ol.innerHTML = '<li class="empty">No messages yet.</li>'; return; }
    for (const m of state.log) {
      const li = document.createElement("li");
      li.className = m.side;
      const meta = document.createElement("span");
      meta.className = "meta";
      meta.textContent = (m.side === "visitor" ? "Visitor (ASL → English)" : "Staff (English → ASL)") + " · " + m.at.toLocaleTimeString();
      li.appendChild(meta);
      li.appendChild(document.createTextNode(m.text));
      ol.appendChild(li);
    }
    ol.scrollTop = ol.scrollHeight;
  }
  $("logClear").onclick = () => { state.log = []; renderLog(); };
  $("logExport").onclick = () => {
    const txt = state.log.map((m) => "[" + m.at.toISOString() + "] " + (m.side === "visitor" ? "Visitor" : "Staff") + ": " + m.text).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([txt || "(empty)"], { type: "text/plain" }));
    a.download = "signbridge-transcript.txt";
    a.click();
  };

  // ---------- speech output for staff ----------
  async function speakForStaff(text) {
    if (!$("speakOut").checked || !text) return;
    try {
      const r = await fetch(u("/api/speech"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
      const ct = r.headers.get("content-type") || "";
      if (r.ok && ct.startsWith("audio")) { new Audio(URL.createObjectURL(await r.blob())).play().catch(() => {}); return; }
    } catch {}
    if ("speechSynthesis" in window) { const u = new SpeechSynthesisUtterance(text); u.lang = "en-US"; speechSynthesis.cancel(); speechSynthesis.speak(u); }
  }

  function showVisitorText(text, segments, note) {
    $("signerText").textContent = text || "(nothing recognized)";
    state.lastSegments = segments || [];
    $("correctForm").classList.toggle("hidden", !text);
    $("correction").value = text || "";
    if (text) { addLog("visitor", text); speakForStaff(text); }
    if (note) setStatus($("signerStatus"), note);
  }

  $("correctForm").onsubmit = async (e) => {
    e.preventDefault();
    const correction = $("correction").value.trim();
    if (!correction) return;
    const seg = state.lastSegments[0];
    try {
      if (seg) await api("/api/feedback", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ segment_id: seg.id, correction }) });
      $("signerText").textContent = correction;
      if (state.log.length && state.log[state.log.length - 1].side === "visitor") { state.log[state.log.length - 1].text = correction; renderLog(); }
      setStatus($("signerStatus"), "Correction saved. Thank you, this helps improve recognition.");
    } catch (err) { setStatus($("signerStatus"), err.message, true); }
  };

  // ---------- camera ----------
  $("camStart").onclick = async () => {
    try {
      state.stream = await navigator.mediaDevices.getUserMedia({ video: { width: 960, height: 720, frameRate: 30 }, audio: false });
      $("cam").srcObject = state.stream;
      $("camOff").hidden = true;
      $("camStart").disabled = true;
      $("clipRecord").disabled = false;
      $("liveStart").disabled = state.mode !== "live";
      setStatus($("signerStatus"), state.mode === "live" ? "Camera ready. Start live signing, or record a clip." : "Camera ready. Record a clip (live signing needs a Sign-Speak API key).");
    } catch (err) { setStatus($("signerStatus"), "Camera unavailable: " + err.message + ". You can upload a video instead.", true); }
  };

  function pickMime() {
    for (const m of ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8", "video/webm", "video/mp4"]) if (window.MediaRecorder && MediaRecorder.isTypeSupported(m)) return m;
    return "";
  }

  $("clipRecord").onclick = () => {
    if (state.recorder && state.recorder.state === "recording") { state.recorder.stop(); return; }
    if (!state.stream) return;
    state.chunks = [];
    const mime = pickMime();
    state.recorder = new MediaRecorder(state.stream, mime ? { mimeType: mime } : undefined);
    state.recorder.ondataavailable = (e) => { if (e.data.size) state.chunks.push(e.data); };
    state.recorder.onstop = () => {
      $("clipRecord").textContent = "Record a clip";
      $("clipRecord").classList.remove("rec");
      const blob = new Blob(state.chunks, { type: state.recorder.mimeType || "video/webm" });
      translateBlob(blob, "clip." + ((state.recorder.mimeType || "").includes("mp4") ? "mp4" : "webm"));
    };
    state.recorder.start();
    $("clipRecord").textContent = "Stop and translate";
    $("clipRecord").classList.add("rec");
    setStatus($("signerStatus"), "Recording… sign your message, then press Stop and translate.");
  };

  $("aslFile").onchange = (e) => { const f = e.target.files[0]; if (f) translateBlob(f, f.name); };

  async function translateBlob(blob, filename) {
    setStatus($("signerStatus"), "Translating ASL with IRIS 5…");
    $("signerText").textContent = "…";
    const fd = new FormData();
    fd.append("file", blob, filename);
    fd.append("hint", "Conversation at a service counter, clinic or pharmacy");
    try {
      const out = await api("/api/translate-sign", { method: "POST", body: fd });
      showVisitorText(out.text, out.segments, out.mode === "demo" ? "Demo result (simulated)." : "Translated with " + (out.model || "IRIS 5") + (out.confidence != null ? " · confidence " + Number(out.confidence).toFixed(2) : ""));
    } catch (err) { $("signerText").textContent = "—"; setStatus($("signerStatus"), err.message, true); }
  }

  // ---------- live signing ----------
  $("liveStart").onclick = async () => {
    if (!state.stream) return;
    try {
      if (!state.rt) {
        state.rt = new window.SignSpeakRealtime({
          stream: state.stream,
          onState: (s) => setStatus($("signerStatus"), "Live session: " + s),
          onEvent: (ev) => {
            if (ev.type === "slr.transcript.delta") $("liveCaption").textContent = ev.text || (ev.segments || []).map((s) => s.text).join(" ");
            if (ev.type === "slr.transcript.done") { $("liveCaption").textContent = ""; showVisitorText(ev.text, ev.segments, "Live translation complete."); state.liveSigning = false; $("liveStop").disabled = true; $("liveStart").disabled = false; }
            if (ev.type === "error") setStatus($("signerStatus"), ev.message || "Live session error", true);
          },
        });
        await state.rt.connect({ continuous: true });
        await state.rt.waitAdmitted();
      }
      state.rt.startSigning();
      state.liveSigning = true;
      $("liveStart").disabled = true;
      $("liveStop").disabled = false;
      setStatus($("signerStatus"), "Listening… sign now, then press Finish signing.");
    } catch (err) { setStatus($("signerStatus"), err.message, true); if (state.rt) { await state.rt.close(); state.rt = null; } }
  };
  $("liveStop").onclick = () => { if (state.rt) { state.rt.stopSigning(); setStatus($("signerStatus"), "Finishing translation…"); } };

  // ---------- staff side ----------
  async function showInAsl(text) {
    text = (text || "").trim();
    if (!text) { setStatus($("staffStatus"), "Type or say a message first.", true); return; }
    setStatus($("staffStatus"), "Generating signing avatar…");
    try {
      const r = await fetch(u("/api/generate-sign"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
      if (!r.ok) { let m = "Generation failed"; try { m = (await r.json()).error || m; } catch {} rateLimited(r.status); throw new Error(m); }
      const ct = r.headers.get("content-type") || "";
      const url = URL.createObjectURL(await r.blob());
      $("avatarOff").hidden = true;
      if (ct.includes("svg")) { $("avatarVideo").hidden = true; $("avatarImg").hidden = false; $("avatarImg").src = url; }
      else { $("avatarImg").hidden = true; $("avatarVideo").hidden = false; $("avatarVideo").src = url; $("avatarVideo").play().catch(() => {}); }
      addLog("staff", text);
      setStatus($("staffStatus"), ct.includes("svg") ? "Demo placeholder shown (simulated)." : "Avatar ready.");
    } catch (err) { setStatus($("staffStatus"), err.message, true); }
  }
  $("staffSend").onclick = () => showInAsl($("staffText").value);
  $("staffText").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) showInAsl($("staffText").value); });
  document.querySelectorAll(".chip").forEach((c) => c.onclick = () => { $("staffText").value = c.dataset.phrase; showInAsl(c.dataset.phrase); });

  // Staff speech: browser speech recognition when available, otherwise record audio and send to Sign-Speak.
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  $("staffMic").onclick = async () => {
    if (SR) {
      const rec = new SR();
      rec.lang = "en-US"; rec.interimResults = false;
      setStatus($("staffStatus"), "Listening to staff…");
      rec.onresult = (e) => { const t = e.results[0][0].transcript; $("staffText").value = t; showInAsl(t); };
      rec.onerror = (e) => setStatus($("staffStatus"), "Speech recognition error: " + e.error, true);
      rec.start();
      return;
    }
    try {
      const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(mic); const parts = [];
      mr.ondataavailable = (e) => parts.push(e.data);
      mr.onstop = async () => {
        mic.getTracks().forEach((t) => t.stop());
        const fd = new FormData(); fd.append("file", new Blob(parts, { type: mr.mimeType }), "speech.webm");
        try { const out = await api("/api/transcribe", { method: "POST", body: fd }); $("staffText").value = out.text; showInAsl(out.text); }
        catch (err) { setStatus($("staffStatus"), err.message, true); }
      };
      mr.start();
      setStatus($("staffStatus"), "Recording staff speech for 6 seconds…");
      setTimeout(() => mr.state === "recording" && mr.stop(), 6000);
    } catch (err) { setStatus($("staffStatus"), "Microphone unavailable: " + err.message, true); }
  };
  $("demoSwitch").onclick = () => {
    state.forceDemo = !state.forceDemo;
    $("demoSwitch").textContent = state.forceDemo ? "Back to live Sign-Speak" : "Switch to Demo mode";
    const b = $("modeBadge");
    b.textContent = state.forceDemo ? "Demo mode · simulated results" : (state.mode === "live" ? "Live · Sign-Speak API" : "Demo mode · simulated results");
    b.classList.toggle("demo", state.forceDemo || state.mode !== "live");
    b.classList.toggle("live", !state.forceDemo && state.mode === "live");
  };
})();
