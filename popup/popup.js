import { MESSAGE_TYPES } from "../shared/constants.js";
import { getSettings, patchSettings } from "../shared/storage.js";

const enabledToggle = document.getElementById("enabled-toggle");
const destinationSelect = document.getElementById("destination-select");
const customUrlRow = document.getElementById("custom-url-row");
const customUrlInput = document.getElementById("custom-url-input");
const statusText = document.getElementById("status-text");
const chatgptEnabledToggle = document.getElementById("chatgpt-enabled-toggle");
const codexEnabledToggle = document.getElementById("codex-enabled-toggle");
const claudeEnabledToggle = document.getElementById("claude-enabled-toggle");
const chatgptDesktopEnabledToggle = document.getElementById("chatgpt-desktop-enabled-toggle");
const codexDesktopEnabledToggle = document.getElementById("codex-desktop-enabled-toggle");
const helperStatusText = document.getElementById("helper-status-text");
const testSwitchButton = document.getElementById("test-switch-button");
const openOptionsButton = document.getElementById("open-options-button");

function withTimeout(promise, timeoutMs, message) {
  let timeoutId = null;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error(message));
    }, timeoutMs);
  });

  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  });
}

function renderDestinationUi(settings) {
  const mode = settings.destinationMode || "tiktok";
  destinationSelect.value = mode;
  customUrlInput.value = settings.customDestinationUrl || "";
  customUrlRow.classList.toggle("is-hidden", mode !== "custom");
}

function renderTargetToggles(settings) {
  chatgptEnabledToggle.checked = settings.aiSites?.chatgpt?.enabled !== false;
  codexEnabledToggle.checked = settings.aiSites?.codex?.enabled !== false;
  claudeEnabledToggle.checked = settings.aiSites?.claude?.enabled !== false;
  chatgptDesktopEnabledToggle.checked = settings.aiApps?.chatgptDesktop?.enabled !== false;
  codexDesktopEnabledToggle.checked = settings.aiApps?.codexDesktop?.enabled !== false;
}

async function refreshUi() {
  const settings = await getSettings();
  const runtimeState = await withTimeout(
    chrome.runtime.sendMessage({
      type: MESSAGE_TYPES.GET_POPUP_STATE
    }),
    1500,
    "Background worker did not respond. Reload the extension on chrome://extensions."
  );

  enabledToggle.checked = settings.enabled;
  renderDestinationUi(settings);
  renderTargetToggles(settings);
  statusText.textContent = runtimeState.statusText || "Ready.";
  helperStatusText.textContent = runtimeState.helperStatusText || "Helper status unavailable.";
  testSwitchButton.disabled = Boolean(runtimeState.testActive);
}

async function patchTargetSettings() {
  await patchSettings({
    aiSites: {
      chatgpt: {
        enabled: chatgptEnabledToggle.checked
      },
      codex: {
        enabled: codexEnabledToggle.checked
      },
      claude: {
        enabled: claudeEnabledToggle.checked
      }
    },
    aiApps: {
      chatgptDesktop: {
        enabled: chatgptDesktopEnabledToggle.checked
      },
      codexDesktop: {
        enabled: codexDesktopEnabledToggle.checked
      }
    }
  });
  await refreshUi();
}

enabledToggle.addEventListener("change", async () => {
  await patchSettings({
    enabled: enabledToggle.checked
  });
  await refreshUi();
});

destinationSelect.addEventListener("change", async () => {
  renderDestinationUi({
    destinationMode: destinationSelect.value,
    customDestinationUrl: customUrlInput.value
  });
  await patchSettings({
    destinationMode: destinationSelect.value
  });
  await refreshUi();
});

customUrlInput.addEventListener("change", async () => {
  await patchSettings({
    customDestinationUrl: customUrlInput.value.trim()
  });
  await refreshUi();
});

for (const toggle of [
  chatgptEnabledToggle,
  codexEnabledToggle,
  claudeEnabledToggle,
  chatgptDesktopEnabledToggle,
  codexDesktopEnabledToggle
]) {
  toggle.addEventListener("change", () => {
    patchTargetSettings().catch((error) => {
      console.error("[TikTokWhileChatGPT/popup] Failed to update target toggles", error);
      statusText.textContent = error.message;
    });
  });
}

testSwitchButton.addEventListener("click", async () => {
  testSwitchButton.disabled = true;
  const response = await chrome.runtime.sendMessage({
    type: MESSAGE_TYPES.RUN_TEST_SWITCH
  });
  statusText.textContent = response.message || "Test switch finished.";

  setTimeout(() => {
    refreshUi().catch((error) => {
      console.error("[TikTokWhileChatGPT/popup] Failed to refresh after test", error);
    });
  }, 250);
});

openOptionsButton.addEventListener("click", async () => {
  await chrome.runtime.openOptionsPage();
});

refreshUi().catch((error) => {
  console.error("[TikTokWhileChatGPT/popup] Failed to initialize", error);
  statusText.textContent = error.message;
});
