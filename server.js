require("dotenv").config();

const { createHash, timingSafeEqual } = require("node:crypto");
const express = require("express");
const path = require("node:path");
const { rateLimit } = require("express-rate-limit");

const app = express();
const port = Number(process.env.PORT) || 3000;
const apiKey = process.env.ELEVENLABS_API_KEY;
const elevenLabsBaseUrl = "https://api.elevenlabs.io/v1";
const maxTextLength = 5000;
const accessUsername = process.env.BASIC_AUTH_USERNAME;
const accessPassword = process.env.BASIC_AUTH_PASSWORD;
const requestTimeoutMs = readPositiveInteger("ELEVENLABS_TIMEOUT_MS", 30000);
const rateLimitWindowMs = readPositiveInteger("RATE_LIMIT_WINDOW_MS", 15 * 60 * 1000);
const generationLimit = readPositiveInteger("GENERATE_RATE_LIMIT_MAX", 10);
const voicesLimit = readPositiveInteger("VOICES_RATE_LIMIT_MAX", 60);
const trustProxyHops = process.env.TRUST_PROXY_HOPS;

if (!accessUsername?.trim() || accessUsername.includes(":")) {
  throw new Error("Set BASIC_AUTH_USERNAME to a non-empty value without colons.");
}
if (!accessPassword || accessPassword.length < 16) {
  throw new Error("Set BASIC_AUTH_PASSWORD to a password of at least 16 characters.");
}

app.disable("x-powered-by");
if (trustProxyHops !== undefined) {
  const parsedTrustProxyHops = Number(trustProxyHops);
  if (!Number.isSafeInteger(parsedTrustProxyHops) || parsedTrustProxyHops < 0) {
    throw new Error("TRUST_PROXY_HOPS must be a non-negative integer.");
  }
  app.set("trust proxy", parsedTrustProxyHops);
}

function readPositiveInteger(name, fallback) {
  const parsed = Number(process.env[name]);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function createRateLimiter(limit, error) {
  return rateLimit({
    windowMs: rateLimitWindowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ error }),
  });
}

const voicesRateLimit = createRateLimiter(
  voicesLimit,
  "Too many voice-list requests. Please wait before trying again.",
);
const generateRateLimit = createRateLimiter(
  generationLimit,
  "Too many generation requests. Please wait before trying again.",
);

function constantTimeEqual(actual, expected) {
  const actualHash = createHash("sha256").update(actual).digest();
  const expectedHash = createHash("sha256").update(expected).digest();
  return timingSafeEqual(actualHash, expectedHash);
}

function parseBasicCredentials(header = "") {
  const match = /^Basic\s+([A-Za-z0-9+/]+={0,2})$/i.exec(header);
  if (!match) return ["", ""];

  const decoded = Buffer.from(match[1], "base64").toString("utf8");
  const separator = decoded.indexOf(":");
  if (separator < 0) return ["", ""];
  return [decoded.slice(0, separator), decoded.slice(separator + 1)];
}

function requireBasicAuth(req, res, next) {
  const [username, password] = parseBasicCredentials(req.get("authorization"));
  const usernameMatches = constantTimeEqual(username, accessUsername);
  const passwordMatches = constantTimeEqual(password, accessPassword);

  if (usernameMatches && passwordMatches) return next();

  res.set({
    "WWW-Authenticate": 'Basic realm="Voice Studio", charset="UTF-8"',
    "Cache-Control": "no-store",
  });
  if (req.path.startsWith("/api/")) {
    return res.status(401).json({ error: "Authentication required." });
  }
  return res.status(401).type("text/plain").send("Authentication required.");
}

function asyncHandler(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function fetchElevenLabs(url, options = {}) {
  return fetch(url, {
    ...options,
    signal: AbortSignal.timeout(requestTimeoutMs),
  });
}

function getApiKeyError(res) {
  if (!apiKey) {
    res.status(503).json({
      error: "ElevenLabs is not configured. Set ELEVENLABS_API_KEY on the server and restart the app.",
    });
    return true;
  }
  return false;
}

async function getElevenLabsError(response) {
  const responseText = await response.text();
  let message = `ElevenLabs request failed (${response.status}).`;

  if (responseText) {
    try {
      const body = JSON.parse(responseText);
      message =
        body.detail?.message ||
        body.detail?.status ||
        body.message ||
        message;
    } catch {
      // Do not return arbitrary upstream HTML or other non-JSON response data.
    }
  }

  return message;
}

app.use("/api/voices", voicesRateLimit);
app.use("/api/generate", generateRateLimit);
app.use(requireBasicAuth);
app.use(express.json({ limit: "64kb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/voices", asyncHandler(async (_req, res) => {
  if (getApiKeyError(res)) return;

  try {
    const response = await fetchElevenLabs(`${elevenLabsBaseUrl}/voices`, {
      headers: { "xi-api-key": apiKey },
    });

    if (!response.ok) {
      return res.status(response.status).json({
        error: await getElevenLabsError(response),
      });
    }

    const data = await response.json();
    return res.json({
      voices: (data.voices || []).map((voice) => ({
        voiceId: voice.voice_id,
        name: voice.name,
        category: voice.category,
        labels: voice.labels,
      })),
    });
  } catch (error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      return res.status(504).json({
        error: "ElevenLabs took too long to respond. Please try again.",
      });
    }
    console.error("Unable to load ElevenLabs voices:", error.message);
    return res.status(502).json({
      error: "Could not reach ElevenLabs. Check the server connection and try again.",
    });
  }
}));

app.post("/api/generate", asyncHandler(async (req, res) => {
  if (getApiKeyError(res)) return;

  const { text, voiceId, voiceSettings = {} } = req.body || {};
  if (typeof text !== "string" || !text.trim()) {
    return res.status(400).json({ error: "Enter a script before generating audio." });
  }
  if (text.length > maxTextLength) {
    return res.status(400).json({
      error: `Your script must be ${maxTextLength.toLocaleString()} characters or fewer.`,
    });
  }
  if (
    typeof voiceId !== "string" ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(voiceId)
  ) {
    return res.status(400).json({ error: "Choose a valid voice." });
  }
  if (
    typeof voiceSettings !== "object" ||
    voiceSettings === null ||
    Array.isArray(voiceSettings)
  ) {
    return res.status(400).json({ error: "Voice settings must be an object." });
  }

  const {
    stability = 0.5,
    similarityBoost = 0.75,
    style = 0,
    useSpeakerBoost = true,
  } = voiceSettings;

  for (const [name, value] of [
    ["stability", stability],
    ["similarityBoost", similarityBoost],
    ["style", style],
  ]) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
      return res.status(400).json({ error: `Voice setting "${name}" must be between 0 and 1.` });
    }
  }
  if (typeof useSpeakerBoost !== "boolean") {
    return res.status(400).json({ error: "Speaker boost must be enabled or disabled." });
  }

  try {
    const response = await fetchElevenLabs(
      `${elevenLabsBaseUrl}/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`,
      {
        method: "POST",
        headers: {
          "xi-api-key": apiKey,
          "Content-Type": "application/json",
          Accept: "audio/mpeg",
        },
        body: JSON.stringify({
          text: text.trim(),
          model_id: "eleven_multilingual_v2",
          voice_settings: {
            stability,
            similarity_boost: similarityBoost,
            style,
            use_speaker_boost: useSpeakerBoost,
          },
        }),
      },
    );

    if (!response.ok) {
      return res.status(response.status).json({
        error: await getElevenLabsError(response),
      });
    }

    res.set({
      "Content-Type": "audio/mpeg",
      "Content-Disposition": 'attachment; filename="voiceover.mp3"',
      "Cache-Control": "no-store",
    });
    return res.send(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      return res.status(504).json({
        error: "Audio generation took too long. Please try again.",
      });
    }
    console.error("Unable to generate ElevenLabs audio:", error.message);
    return res.status(502).json({
      error: "Could not reach ElevenLabs. Check the server connection and try again.",
    });
  }
}));

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "API endpoint not found." });
});

app.use((error, _req, res, next) => {
  if (res.headersSent) return next(error);

  let status = Number(error.status || error.statusCode);
  if (!Number.isInteger(status) || status < 400 || status > 599) status = 500;

  let message;
  if (error.type === "entity.parse.failed") {
    status = 400;
    message = "Request body must be valid JSON.";
  } else if (error.type === "entity.too.large") {
    status = 413;
    message = "Request body is too large.";
  } else if (status >= 500) {
    console.error("Unhandled request error:", error);
    message = "An unexpected server error occurred. Please try again.";
  } else {
    message = error.message || "The request could not be completed.";
  }

  if (_req.path.startsWith("/api/")) {
    return res.status(status).json({ error: message });
  }
  return res.status(status).json({ error: message });
});

if (require.main === module) {
  app.listen(port, () => {
    console.log(`AI Voiceover Studio listening on port ${port}`);
  });
}

module.exports = { app };
