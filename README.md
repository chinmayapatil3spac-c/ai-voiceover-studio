# AI Voiceover Studio

A responsive text-to-speech studio powered by the ElevenLabs API. The frontend is served by a small Node.js/Express backend, which keeps the ElevenLabs API key off the browser.

## Requirements

- Node.js 18 or newer
- An ElevenLabs account and API key

## Run locally

1. Install dependencies:

   ```sh
   npm install
   ```

2. Copy `.env.example` to `.env`:

   ```sh
   cp .env.example .env
   ```

   Set `ELEVENLABS_API_KEY`, `BASIC_AUTH_USERNAME`, and `BASIC_AUTH_PASSWORD` in `.env`. The password must be at least 16 characters. Generate a strong password with:

   ```sh
   openssl rand -base64 24
   ```

   Never put these values in frontend code or commit `.env`.

3. Start the server:

   ```sh
   npm start
   ```

4. Open [http://localhost:3000](http://localhost:3000) and sign in with the Basic Auth username and password. Available voices are loaded from your ElevenLabs account. Select a voice, enter a script, adjust the supported voice settings, and generate audio. Use the audio player to preview it or the download link to save the MP3.

The server refuses to start without valid Basic Auth credentials. ElevenLabs calls also require a configured API key and a working connection; without the key, the backend returns a configuration error rather than simulating successful generation.

## Configuration

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `ELEVENLABS_API_KEY` | For voice listing/generation | — | Secret API key used only by the backend |
| `BASIC_AUTH_USERNAME` | Yes | — | Username required to access the app and API |
| `BASIC_AUTH_PASSWORD` | Yes | — | Password required to access the app; minimum 16 characters |
| `PORT` | No | `3000` | HTTP port |
| `ELEVENLABS_TIMEOUT_MS` | No | `30000` | Timeout for each ElevenLabs request |
| `RATE_LIMIT_WINDOW_MS` | No | `900000` | Rate-limit window in milliseconds |
| `GENERATE_RATE_LIMIT_MAX` | No | `10` | Generation requests allowed per client per window |
| `VOICES_RATE_LIMIT_MAX` | No | `60` | Voice-list requests allowed per client per window |
| `TRUST_PROXY_HOPS` | No | `0` | Number of trusted reverse-proxy hops when determining client IP |

## Security and deployment

This is intended as a private initial deployment, not a public multi-user service. Deploy to a Node.js 18+ host and set `BASIC_AUTH_USERNAME`, a unique strong `BASIC_AUTH_PASSWORD`, and `ELEVENLABS_API_KEY` as server-side environment secrets. Also set `PORT` if required by the host, then run `npm start`. Do not upload `.env`, place secrets in frontend/build variables, or commit credentials.

Use HTTPS for any deployment beyond localhost because HTTP Basic credentials are sent with each request. Keep the service behind an access-controlled HTTPS ingress and do not expose the Node.js port directly to the public internet. The backend applies in-memory per-client limits of 10 generations and 60 voice-list requests per 15 minutes by default, before authentication; adjust the listed variables to suit the deployment. These limits are per process and reset when it restarts. For multiple app instances, use a shared rate-limit store or enforce limits at the ingress. Behind a reverse proxy, requests may share the proxy's client IP for rate limiting. Set `TRUST_PROXY_HOPS` only to the exact number of trusted proxy hops; leave it at `0` if the server is directly accessible. Never trust arbitrary forwarded headers from untrusted clients.

The ElevenLabs API key remains on the backend. The API key must have access to the ElevenLabs text-to-speech and voice-list endpoints. Usage and any resulting charges are subject to your ElevenLabs plan.

## API

- `GET /api/voices` — fetch available voices from ElevenLabs.
- `POST /api/generate` — generate MP3 audio. Accepts JSON with `text`, `voiceId`, and optional `voiceSettings` (`stability`, `similarityBoost`, `style`, `useSpeakerBoost`).

The backend validates request values, applies access control and rate limits, times out upstream requests, and returns JSON error messages.
