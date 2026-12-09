const form = document.querySelector("#studio-form");
const scriptInput = document.querySelector("#script-text");
const charCount = document.querySelector("#char-count");
const voiceSelect = document.querySelector("#voice-select");
const voiceHint = document.querySelector("#voice-hint");
const generateButton = document.querySelector("#generate-button");
const errorMessage = document.querySelector("#error-message");
const resultCard = document.querySelector("#result-card");
const audioPlayer = document.querySelector("#audio-player");
const downloadLink = document.querySelector("#download-link");
const storyForm = document.querySelector("#story-form");
const storyTopic = document.querySelector("#story-topic");
const storyGenerateButton = document.querySelector("#story-generate-button");
const storyErrorMessage = document.querySelector("#story-error-message");
const storyResult = document.querySelector("#story-result");
const storyOutput = document.querySelector("#story-output");
const useStoryButton = document.querySelector("#use-story-button");
let audioObjectUrl;
let generatedStory = "";

function updateGenerateButton() {
  generateButton.disabled =
    !scriptInput.value.trim() || !voiceSelect.value || generateButton.classList.contains("is-loading");
}

function showError(message) {
  errorMessage.textContent = message;
  errorMessage.hidden = false;
}

function clearError() {
  errorMessage.textContent = "";
  errorMessage.hidden = true;
}

function showStoryError(message) {
  storyErrorMessage.textContent = message;
  storyErrorMessage.hidden = false;
}

function clearStoryError() {
  storyErrorMessage.textContent = "";
  storyErrorMessage.hidden = true;
}

function updateStoryButton() {
  storyGenerateButton.disabled =
    !storyTopic.value.trim() || storyGenerateButton.classList.contains("is-loading");
}

async function getResponseError(response, fallback) {
  try {
    if ((response.headers.get("content-type") || "").includes("application/json")) {
      const data = await response.json();
      if (typeof data.error === "string" && data.error.trim()) return data.error;
    }
  } catch {
    // Use the status-based fallback when the error response is not valid JSON.
  }

  const statusText = response.statusText ? ` ${response.statusText}` : "";
  return `${fallback} (HTTP ${response.status}${statusText}).`;
}

function getErrorMessage(error, fallback) {
  if (error instanceof TypeError) {
    return "Could not connect to Voice Studio. Check your connection and try again.";
  }
  if (error instanceof SyntaxError) {
    return "The server returned an unreadable response. Please refresh and try again.";
  }
  return error.message || fallback;
}

function updateRangeOutput(inputId, outputId) {
  const input = document.getElementById(inputId);
  const output = document.getElementById(outputId);
  const percentage = Math.round(Number(input.value) * 100);
  output.value = `${percentage}%`;
  output.textContent = `${percentage}%`;
  input.style.background = `linear-gradient(to right, var(--lime) ${percentage}%, #44463f ${percentage}%)`;
}

async function loadVoices() {
  try {
    const response = await fetch("/api/voices");
    if (!response.ok) {
      throw new Error(await getResponseError(response, "Could not load your voices."));
    }
    const data = await response.json();
    if (!Array.isArray(data.voices)) {
      throw new Error("The server returned an invalid voice list. Please refresh and try again.");
    }

    voiceSelect.replaceChildren(new Option("Select a voice", ""));
    for (const voice of data.voices) {
      const label = voice.category ? `${voice.name} · ${voice.category}` : voice.name;
      voiceSelect.add(new Option(label, voice.voiceId));
    }
    voiceSelect.disabled = data.voices.length === 0;
    voiceHint.textContent = data.voices.length
      ? `${data.voices.length} voice${data.voices.length === 1 ? "" : "s"} available from your account.`
      : "No voices were returned by ElevenLabs for this account.";
    if (!data.voices.length) showError("No voices are available for this ElevenLabs account.");
  } catch (error) {
    voiceSelect.replaceChildren(new Option("Voices unavailable", ""));
    voiceHint.textContent = "Check your access and server configuration, then refresh to try again.";
    showError(getErrorMessage(error, "Could not load your voices."));
  } finally {
    updateGenerateButton();
  }
}

scriptInput.addEventListener("input", () => {
  charCount.textContent = `${scriptInput.value.length.toLocaleString()} / 5,000`;
  updateGenerateButton();
});
storyTopic.addEventListener("input", updateStoryButton);
voiceSelect.addEventListener("change", updateGenerateButton);

for (const [inputId, outputId] of [
  ["stability", "stability-value"],
  ["similarity", "similarity-value"],
  ["style", "style-value"],
]) {
  const input = document.getElementById(inputId);
  updateRangeOutput(inputId, outputId);
  input.addEventListener("input", () => updateRangeOutput(inputId, outputId));
}

storyForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearStoryError();
  storyResult.hidden = true;
  generatedStory = "";
  storyGenerateButton.classList.add("is-loading");
  storyGenerateButton.disabled = true;

  try {
    const response = await fetch("/api/story", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        topic: storyTopic.value.trim(),
        genre: document.querySelector("#story-genre").value,
        language: document.querySelector("#story-language").value,
      }),
    });

    if (!response.ok) {
      throw new Error(await getResponseError(response, "Story generation failed. Please try again."));
    }

    const data = await response.json();
    if (typeof data.story !== "string" || !data.story.trim()) {
      throw new Error("The server returned an empty story. Please try again.");
    }

    generatedStory = data.story.trim();
    storyOutput.textContent = generatedStory;
    storyResult.hidden = false;
    storyResult.scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch (error) {
    showStoryError(getErrorMessage(error, "Story generation failed. Please try again."));
  } finally {
    storyGenerateButton.classList.remove("is-loading");
    updateStoryButton();
  }
});

useStoryButton.addEventListener("click", () => {
  if (!generatedStory) return;
  scriptInput.value = generatedStory;
  scriptInput.dispatchEvent(new Event("input", { bubbles: true }));
  scriptInput.focus();
  scriptInput.scrollIntoView({ behavior: "smooth", block: "center" });
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearError();
  resultCard.hidden = true;
  generateButton.classList.add("is-loading");
  generateButton.disabled = true;

  try {
    const response = await fetch("/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: scriptInput.value,
        voiceId: voiceSelect.value,
        voiceSettings: {
          stability: Number(document.querySelector("#stability").value),
          similarityBoost: Number(document.querySelector("#similarity").value),
          style: Number(document.querySelector("#style").value),
          useSpeakerBoost: document.querySelector("#speaker-boost").checked,
        },
      }),
    });

    if (!response.ok) {
      throw new Error(await getResponseError(response, "Audio generation failed. Please try again."));
    }

    const audioBlob = await response.blob();
    if (!audioBlob.size) throw new Error("ElevenLabs returned an empty audio file. Please try again.");
    if (audioObjectUrl) URL.revokeObjectURL(audioObjectUrl);
    audioObjectUrl = URL.createObjectURL(audioBlob);
    audioPlayer.src = audioObjectUrl;
    downloadLink.href = audioObjectUrl;
    resultCard.hidden = false;
    resultCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch (error) {
    showError(getErrorMessage(error, "Audio generation failed. Please try again."));
  } finally {
    generateButton.classList.remove("is-loading");
    updateGenerateButton();
  }
});

loadVoices();
