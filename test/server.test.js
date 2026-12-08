const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const http = require("node:http");
const { after, before, test } = require("node:test");

process.env.BASIC_AUTH_USERNAME = randomBytes(12).toString("hex");
process.env.BASIC_AUTH_PASSWORD = randomBytes(24).toString("base64url");
process.env.ELEVENLABS_API_KEY = randomBytes(24).toString("hex");
process.env.ELEVENLABS_TIMEOUT_MS = "30";
process.env.RATE_LIMIT_WINDOW_MS = "60000";
process.env.GENERATE_RATE_LIMIT_MAX = "4";
process.env.VOICES_RATE_LIMIT_MAX = "3";
process.env.TRUST_PROXY_HOPS = "0";

const originalFetch = global.fetch;
let voicesRequestCount = 0;
let generationRequest;
let generationTimesOut = false;
global.fetch = async (url, options) => {
  if (String(url).endsWith("/voices")) {
    voicesRequestCount += 1;
    if (voicesRequestCount === 1) {
      return new Promise((_resolve, reject) => {
        const signal = options.signal;
        const rejectTimeout = () => reject(signal.reason);
        if (signal.aborted) rejectTimeout();
        else signal.addEventListener("abort", rejectTimeout, { once: true });
      });
    }

    return new Response(
      JSON.stringify({
        voices: [{ voice_id: "voice123", name: "Test Voice", category: "test" }],
      }),
      { headers: { "Content-Type": "application/json" } },
    );
  }

  generationRequest = { url: String(url), options };
  if (generationTimesOut) {
    return new Promise((_resolve, reject) => {
      const signal = options.signal;
      const rejectTimeout = () => reject(signal.reason);
      if (signal.aborted) rejectTimeout();
      else signal.addEventListener("abort", rejectTimeout, { once: true });
    });
  }
  return new Response(Buffer.from("test-mp3"), {
    headers: { "Content-Type": "audio/mpeg" },
  });
};

const { app } = require("../server");
let server;
let serverPort;

function request(path, { method = "GET", body, authenticated = true } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { Connection: "close" };
    if (authenticated) {
      headers.Authorization = `Basic ${Buffer.from(
        `${process.env.BASIC_AUTH_USERNAME}:${process.env.BASIC_AUTH_PASSWORD}`,
      ).toString("base64")}`;
    }
    if (body !== undefined) headers["Content-Type"] = "application/json";

    const req = http.request(
      { host: "127.0.0.1", port: serverPort, path, method, headers },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  serverPort = server.address().port;
});

after(async () => {
  global.fetch = originalFetch;
  await new Promise((resolve) => server.close(resolve));
});

test("requires Basic Auth for the studio and API", async () => {
  const page = await request("/", { authenticated: false });
  assert.equal(page.status, 401);
  assert.match(page.headers["www-authenticate"], /^Basic realm=/);

  const voices = await request("/api/voices", { authenticated: false });
  assert.equal(voices.status, 401);
  assert.deepEqual(JSON.parse(voices.body), { error: "Authentication required." });

  const authorizedPage = await request("/");
  assert.equal(authorizedPage.status, 200);
});

test("times out ElevenLabs voice requests and returns JSON", async () => {
  const response = await request("/api/voices");
  assert.equal(response.status, 504);
  assert.match(JSON.parse(response.body).error, /too long to respond/i);
});

test("lists voices and rate limits requests per client", async () => {
  const success = await request("/api/voices");
  assert.equal(success.status, 200);
  assert.deepEqual(JSON.parse(success.body).voices[0], {
    voiceId: "voice123",
    name: "Test Voice",
    category: "test",
  });

  const limited = await request("/api/voices");
  assert.equal(limited.status, 429);
  assert.equal(typeof JSON.parse(limited.body).error, "string");
});

test("validates generation input, returns MP3, and enforces generation limits", async () => {
  const invalid = await request("/api/generate", {
    method: "POST",
    body: JSON.stringify({
      text: "hello",
      voiceId: "voice123",
      voiceSettings: { stability: 2 },
    }),
  });
  assert.equal(invalid.status, 400);
  assert.match(JSON.parse(invalid.body).error, /between 0 and 1/);

  const malformed = await request("/api/generate", {
    method: "POST",
    body: "{",
  });
  assert.equal(malformed.status, 400);
  assert.deepEqual(JSON.parse(malformed.body), {
    error: "Request body must be valid JSON.",
  });

  const generated = await request("/api/generate", {
    method: "POST",
    body: JSON.stringify({ text: "hello", voiceId: "voice123" }),
  });
  assert.equal(generated.status, 200);
  assert.equal(generated.headers["content-type"], "audio/mpeg");
  assert.match(generated.headers["content-disposition"], /voiceover\.mp3/);
  assert.equal(generated.body.toString(), "test-mp3");
  assert.equal(generationRequest.options.headers["xi-api-key"], process.env.ELEVENLABS_API_KEY);
  assert.match(generationRequest.url, /text-to-speech\/voice123\?output_format=mp3_44100_128/);

  generationTimesOut = true;
  const timedOut = await request("/api/generate", {
    method: "POST",
    body: JSON.stringify({ text: "hello", voiceId: "voice123" }),
  });
  assert.equal(timedOut.status, 504);
  assert.match(JSON.parse(timedOut.body).error, /generation took too long/i);

  const limited = await request("/api/generate", {
    method: "POST",
    body: JSON.stringify({ text: "hello", voiceId: "voice123" }),
  });
  assert.equal(limited.status, 429);
  assert.equal(typeof JSON.parse(limited.body).error, "string");
});

test("returns JSON for unknown API routes", async () => {
  const response = await request("/api/unknown");
  assert.equal(response.status, 404);
  assert.deepEqual(JSON.parse(response.body), { error: "API endpoint not found." });
});
