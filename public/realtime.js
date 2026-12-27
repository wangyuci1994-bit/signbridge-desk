// Browser WebRTC client for Sign-Speak real-time ASL recognition.
// Flow (docs.sign-speak.com/guides/realtime): server mints client secret -> browser posts SDP offer
// to /realtime/calls -> data channel "sign-speak-events" -> slr.start / slr.stop -> transcripts.
(function () {
  const API = "https://api.sign-speak.com/v1";

  class RealtimeSession {
    constructor({ stream, onEvent, onState }) {
      this.stream = stream;
      this.onEvent = onEvent || (() => {});
      this.onState = onState || (() => {});
      this.pc = null;
      this.channel = null;
      this.callUrl = null;
      this.secret = null;
      this.admitted = false;
    }

    async connect({ continuous = true } = {}) {
      this.onState("requesting session");
      const r = await fetch("/api/realtime-secret", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ modalities: ["slr"], model: "iris.5.glance", continuous }),
      });
      const info = await r.json();
      if (!r.ok) throw new Error(info.error || "Could not start a live session");
      this.secret = info.client_secret.value;

      const pc = new RTCPeerConnection({ iceServers: info.ice_servers || [] });
      this.pc = pc;
      this.channel = pc.createDataChannel("sign-speak-events");
      this.channel.onmessage = (e) => {
        let ev; try { ev = JSON.parse(e.data); } catch { return; }
        if (ev.type === "session.admitted") { this.admitted = true; this.onState("ready"); }
        if (ev.type === "session.waiting") this.onState("waiting for a slot");
        this.onEvent(ev);
      };
      // The offer needs an audio section before the video.
      const audio = this.stream.getAudioTracks()[0];
      if (audio) pc.addTrack(audio, this.stream); else pc.addTransceiver("audio", { direction: "recvonly" });
      const video = this.stream.getVideoTracks()[0];
      if (!video) throw new Error("No camera video track");
      pc.addTrack(video, this.stream);

      await pc.setLocalDescription(await pc.createOffer());
      await this.waitIce(pc);
      this.onState("connecting");
      const res = await fetch(API + "/realtime/calls", {
        method: "POST",
        headers: { Authorization: "Bearer " + this.secret, "Content-Type": "application/sdp" },
        body: pc.localDescription.sdp,
      });
      if (res.status !== 201) {
        let msg = "Live connection failed (" + res.status + ")";
        try { const j = await res.json(); msg = j.error?.message || msg; } catch {}
        throw new Error(msg);
      }
      const loc = res.headers.get("Location");
      this.callUrl = loc ? new URL(loc, API).href : null;
      await pc.setRemoteDescription({ type: "answer", sdp: await res.text() });
    }

    waitIce(pc) {
      if (pc.iceGatheringState === "complete") return Promise.resolve();
      return new Promise((resolve) => {
        const t = setTimeout(resolve, 4000);
        pc.addEventListener("icegatheringstatechange", () => {
          if (pc.iceGatheringState === "complete") { clearTimeout(t); resolve(); }
        });
      });
    }

    waitAdmitted(ms = 30000) {
      if (this.admitted) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("Timed out waiting for a live session slot")), ms);
        const h = (e) => { let ev; try { ev = JSON.parse(e.data); } catch { return; }
          if (ev.type === "session.admitted") { clearTimeout(t); this.channel.removeEventListener("message", h); resolve(); }
          if (ev.type === "error" && ev.fatal) { clearTimeout(t); reject(new Error(ev.message || "Live session error")); }
        };
        this.channel.addEventListener("message", h);
      });
    }

    send(ev) {
      if (this.channel && this.channel.readyState === "open") {
        this.channel.send(JSON.stringify({ event_id: crypto.randomUUID(), ...ev }));
      }
    }
    startSigning() { this.send({ type: "slr.start" }); }
    stopSigning() { this.send({ type: "slr.stop" }); }

    async close() {
      if (this.callUrl && this.secret) {
        try { await fetch(this.callUrl, { method: "DELETE", headers: { Authorization: "Bearer " + this.secret } }); } catch {}
      }
      try { this.pc && this.pc.close(); } catch {}
      this.pc = null; this.callUrl = null;
    }
  }

  window.SignSpeakRealtime = RealtimeSession;
})();
