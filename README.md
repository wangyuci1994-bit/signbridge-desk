# SignBridge Desk

Two-way ASL conversation desk for service counters, built on the **Sign-Speak API** and **IRIS 5** for The IRIS 5 Hackathon.

A Deaf or hard-of-hearing visitor signs ASL to the camera. IRIS 5 turns it into English text, shown in large type and read aloud for the staff member. Staff reply by typing, tapping a common counter phrase, or speaking, and Sign-Speak renders the reply as a signing avatar video. Both sides share one conversation log.

## Highlights

- **Visitor to staff (ASL to English):** live camera recognition over WebRTC with IRIS 5 continuous mode, or record a clip / upload a video through `POST /v1/sign/translations`.
- **Staff to visitor (English to ASL):** signing avatar video from `POST /v1/sign/generations`, with eight one-tap counter phrases (greeting, seat, ID and insurance, allergies, pickup time, payment, write it down, thanks).
- **Spoken output for staff:** recognized ASL is read aloud with `POST /v1/audio/speech` (browser speech as fallback).
- **Staff speech input:** browser speech recognition, falling back to recorded audio sent to `POST /v1/audio/transcriptions`.
- **Correction loop:** the visitor can correct a recognized sentence; the correction is sent to `POST /v1/feedback`.
- **Optional text translation:** `POST /v1/text/translations` is proxied for multilingual staff.
- **Privacy:** uploaded media is deleted from Sign-Speak as soon as the job finishes; transcripts stay in the browser.
- **Demo mode:** without a key, or with `?demo=1`, the app runs a clearly labeled simulation so the interface can be explored offline.
- **Credit protection:** per-IP limit (default 20 live calls per hour) and a global hourly cap; when limited, the API returns a clear message and the page offers a switch to Demo mode.

## Architecture

```
 Browser (camera, microphone, WebRTC)            Server (Node.js, no dependencies)         Sign-Speak API v1
 ┌───────────────────────────────┐   /api/*   ┌──────────────────────────────────┐  HTTPS  ┌──────────────────────────┐
 │ Visitor panel: live / clip    │ ─────────► │ Holds secret key (never sent to  │ ──────► │ /files                   │
 │ Staff panel: text, phrases,   │ ◄───────── │ the browser), polls jobs,        │ ◄────── │ /sign/translations       │
 │ speech                        │  results   │ deletes uploads, rate limits     │         │ /sign/generations        │
 │ Conversation log              │            └──────────────────────────────────┘         │ /audio/speech            │
 │                               │  client secret only                                     │ /audio/transcriptions    │
 │ Live signing (WebRTC) ────────┼───────────────────────────────────────────────────────► │ /realtime/*              │
 └───────────────────────────────┘                                                         │ /feedback, /text/...     │
                                                                                           └──────────────────────────┘
```

## Sign-Speak endpoints used

| Endpoint | Use in SignBridge Desk |
| --- | --- |
| `POST /v1/files`, `GET/DELETE /v1/files/{id}` | Upload clips and audio, wait until ready, delete after use |
| `POST /v1/sign/translations` | ASL video to English with `iris.5.glance` |
| `POST /v1/sign/generations` | English to signing avatar video (`slg.3.md`) |
| `POST /v1/audio/speech` | Read recognized text aloud (`tts.1`) |
| `POST /v1/audio/transcriptions` | Staff speech to text (`asr.1`) |
| `POST /v1/text/translations` | Optional translation of recognized text |
| `POST /v1/realtime/client_secrets` + WebRTC `/v1/realtime/calls` | Live camera recognition with continuous captions |
| `POST /v1/feedback` | Visitor corrections on recognized segments |

## Run locally

Requires Node.js 18 or newer. There are no npm dependencies.

```bash
npm start                 # Demo mode: http://localhost:8787
```

For live mode, copy `.env.example` to `.env.local`, add your Sign-Speak secret key, then run `npm start` again. You can also pass the key directly:

```bash
SIGN_SPEAK_API_KEY=your_key npm start
```

The key is read only on the server. The browser receives only short-lived real-time client secrets.

## Tests

```bash
npm test
```

The suite starts a local mock of the Sign-Speak v1 API and checks live and demo flows, upload deletion, text translation, the health check, forced demo mode and the per-IP rate limit (20 checks).

## Accessibility design

- Large recognized text, large tap targets (at least 48 px) and visible keyboard focus.
- High contrast mode and larger text mode toggles.
- Visitor and staff sides are separated by position, label and color, and never by color alone.
- Status messages use `role="status"` / `aria-live` so screen readers announce results.
- Respects `prefers-reduced-motion`; layout adapts to phones.
- Visual-first conversation log that can be downloaded as a text transcript.

## Deployment

Any Node host works: build command is empty, start command `npm start`, and `PORT` is provided by the host. Set `SIGN_SPEAK_API_KEY` as an environment variable. `GET /healthz` reports the current mode.

## License

MIT © 2026 Yuci Wang
