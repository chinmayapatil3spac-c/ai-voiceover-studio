const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const http = require("node:http");
const { after, before, test } = require("node:test");

process.env.BASIC_AUTH_USERNAME = randomBytes(12).toString("hex");
process.env.BASIC_AUTH_PASSWORD = randomBytes(24).toString("base64url");
process.env.ELEVENLABS_API_KEY = randomBytes(24).toString("hex");
process.env.OPENAI_API_KEY = randomBytes(24).toString("hex");
process.env.ELEVENLABS_TIMEOUT_MS = "30";
process.env.RATE_LIMIT_WINDOW_MS = "60000";
process.env.GENERATE_RATE_LIMIT_MAX = "4";
process.env.VOICES_RATE_LIMIT_MAX = "3";
process.env.STORY_RATE_LIMIT_MAX = "10";
process.env.TRUST_PROXY_HOPS = "0";

const originalFetch = global.fetch;
let voicesRequestCount = 0;
let generationRequest;
let generationTimesOut = false;
let openAiMode = "success";
let openAiRequest;
global.fetch = async (url, options) => {
  const requestUrl = String(url);
  if (requestUrl === "https://api.openai.com/v1/chat/completions") {
    openAiRequest = { url: requestUrl, options };
    if (openAiMode === "timeout") {
      return new Promise((_resolve, reject) => {
        const signal = options.signal;
        const rejectTimeout = () => reject(signal.reason);
        if (signal.aborted) rejectTimeout();
        else signal.addEventListener("abort", rejectTimeout, { once: true });
      });
    }
    if (openAiMode === "api-error") {
      return new Response(
        JSON.stringify({ error: { message: "private upstream detail" } }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      );
    }
    if (openAiMode === "oversized") {
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "x".repeat(5001) } }] }),
        { headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: "Mira opened the door. “The stars are singing,” she whispered." } }],
      }),
      { headers: { "Content-Type": "application/json" } },
    );
  }

  if (requestUrl.endsWith("/voices")) {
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

test("generates a story through OpenAI Chat Completions", async () => {
  openAiMode = "success";
  const response = await request("/api/story", {
    method: "POST",
    body: JSON.stringify({
      topic: "A lighthouse that appears only at midnight",
      genre: "mystery",
      language: "English",
    }),
  });

  assert.equal(response.status, 200);
  assert.equal(
    JSON.parse(response.body).story,
    "Mira opened the door. “The stars are singing,” she whispered.",
  );
  assert.equal(openAiRequest.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(
    openAiRequest.options.headers.Authorization,
    `Bearer ${process.env.OPENAI_API_KEY}`,
  );
  const requestBody = JSON.parse(openAiRequest.options.body);
  assert.equal(requestBody.model, "gpt-4.1-mini");
  assert.equal(requestBody.max_completion_tokens, 1200);
  assert.match(requestBody.messages[1].content, /mystery story/i);
  assert.match(requestBody.messages[1].content, /English/);
  assert.match(requestBody.messages[1].content, /lighthouse that appears only at midnight/);
});

test("returns a clear configuration error when the OpenAI key is missing", async () => {
  const configuredKey = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;

  try {
    const response = await request("/api/story", {
      method: "POST",
      body: JSON.stringify({ topic: "A quiet moon", genre: "fantasy", language: "Hindi" }),
    });
    assert.equal(response.status, 503);
    assert.match(JSON.parse(response.body).error, /OPENAI_API_KEY/);
  } finally {
    process.env.OPENAI_API_KEY = configuredKey;
  }
});

test("validates story topic, genre, and language", async () => {
  const invalidTopic = await request("/api/story", {
    method: "POST",
    body: JSON.stringify({ topic: " ", genre: "fantasy", language: "English" }),
  });
  assert.equal(invalidTopic.status, 400);
  assert.match(JSON.parse(invalidTopic.body).error, /topic/i);

  const invalidLanguage = await request("/api/story", {
    method: "POST",
    body: JSON.stringify({ topic: "A quiet moon", genre: "fantasy", language: "French" }),
  });
  assert.equal(invalidLanguage.status, 400);
  assert.match(JSON.parse(invalidLanguage.body).error, /English, Hindi, or Marathi/);

  const invalidGenre = await request("/api/story", {
    method: "POST",
    body: JSON.stringify({ topic: "A quiet moon", genre: "western", language: "English" }),
  });
  assert.equal(invalidGenre.status, 400);
  assert.match(JSON.parse(invalidGenre.body).error, /supported story genre/i);

  const oversizedTopic = await request("/api/story", {
    method: "POST",
    body: JSON.stringify({ topic: "x".repeat(201), genre: "fantasy", language: "English" }),
  });
  assert.equal(oversizedTopic.status, 400);
  assert.match(JSON.parse(oversizedTopic.body).error, /200 characters or fewer/);
});

test("hides OpenAI errors and reports upstream timeouts", async () => {
  openAiMode = "api-error";
  const upstreamError = await request("/api/story", {
    method: "POST",
    body: JSON.stringify({ topic: "A quiet moon", genre: "fantasy", language: "Marathi" }),
  });
  assert.equal(upstreamError.status, 502);
  assert.doesNotMatch(upstreamError.body.toString(), /private upstream detail/);
  assert.match(JSON.parse(upstreamError.body).error, /temporarily unavailable/i);

  openAiMode = "timeout";
  const timeout = await request("/api/story", {
    method: "POST",
    body: JSON.stringify({ topic: "A quiet moon", genre: "fantasy", language: "Marathi" }),
  });
  assert.equal(timeout.status, 504);
  assert.match(JSON.parse(timeout.body).error, /story generation took too long/i);

  openAiMode = "oversized";
  const oversizedStory = await request("/api/story", {
    method: "POST",
    body: JSON.stringify({ topic: "A quiet moon", genre: "fantasy", language: "Marathi" }),
  });
  assert.equal(oversizedStory.status, 502);
  assert.match(JSON.parse(oversizedStory.body).error, /too long/i);
});

test("rate limits story generation requests", async () => {
  openAiMode = "success";
  const withinLimit = await request("/api/story", {
    method: "POST",
    body: JSON.stringify({ topic: "A quiet moon", genre: "fantasy", language: "Marathi" }),
  });
  assert.equal(withinLimit.status, 200);

  const overLimit = await request("/api/story", {
    method: "POST",
    body: JSON.stringify({ topic: "A quiet moon", genre: "fantasy", language: "Marathi" }),
  });
  assert.equal(overLimit.status, 429);
  assert.match(JSON.parse(overLimit.body).error, /too many story requests/i);
});
