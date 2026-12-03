const apiKeyInput = document.getElementById("apiKey");
const modelInput = document.getElementById("model");
const autoSubmitInput = document.getElementById("autoSubmit");
const solveBtn = document.getElementById("solveBtn");
const stopBtn = document.getElementById("stopBtn");
const statusEl = document.getElementById("status");

// Load saved settings
chrome.storage.local.get(["apiKey", "model", "autoSubmit"], (res) => {
  if (res.apiKey) apiKeyInput.value = res.apiKey;
  if (res.model) modelInput.value = res.model;
  if (typeof res.autoSubmit === "boolean") autoSubmitInput.checked = res.autoSubmit;
});

solveBtn.addEventListener("click", async () => {
  const apiKey = apiKeyInput.value.trim();
  const model = modelInput.value.trim() || "gemini-2.5-flash";
  const autoSubmit = autoSubmitInput.checked;

  if (!apiKey) {
    statusEl.textContent = "Pehle Gemini API key daalo.";
    return;
  }

  chrome.storage.local.set({ apiKey, model, autoSubmit });
  statusEl.textContent = "Injecting & solving...";
  solveBtn.style.display = "none";
  stopBtn.style.display = "block";

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ["content.js"]
  });

  chrome.tabs.sendMessage(tab.id, {
    action: "START_SOLVE",
    apiKey,
    model,
    autoSubmit
  });
});

stopBtn.addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  chrome.tabs.sendMessage(tab.id, { action: "STOP_SOLVE" });
  statusEl.textContent = "Stopped.";
  solveBtn.style.display = "block";
  stopBtn.style.display = "none";
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "STATUS") {
    statusEl.textContent = msg.text;
  }
  if (msg.type === "DONE") {
    solveBtn.style.display = "block";
    stopBtn.style.display = "none";
  }
});