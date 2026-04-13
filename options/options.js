import { clampSetting } from "../shared/constants.js";
import { getSettings, saveSettings } from "../shared/storage.js";

const switchDelayInput = document.getElementById("switch-delay-ms");
const finishSettleInput = document.getElementById("finish-settle-ms");
const switchBackDelayInput = document.getElementById("switch-back-delay-ms");
const destinationSiteInput = document.getElementById("destination-site");
const tiktokUrlInput = document.getElementById("tiktok-url");
const instagramUrlInput = document.getElementById("instagram-url");
const customDestinationUrlInput = document.getElementById("custom-destination-url");
const debugModeInput = document.getElementById("debug-mode");
const pauseTikTokInput = document.getElementById("pause-tiktok-on-return");
const chatgptEnabledInput = document.getElementById("chatgpt-enabled");
const codexEnabledInput = document.getElementById("codex-enabled");
const claudeEnabledInput = document.getElementById("claude-enabled");
const chatgptDesktopEnabledInput = document.getElementById("chatgpt-desktop-enabled");
const codexDesktopEnabledInput = document.getElementById("codex-desktop-enabled");
const saveButton = document.getElementById("save-button");
const saveStatus = document.getElementById("save-status");

function renderSettings(settings) {
  switchDelayInput.value = settings.switchDelayMs;
  finishSettleInput.value = settings.finishSettleMs;
  switchBackDelayInput.value = settings.switchBackDelayMs;
  destinationSiteInput.value = settings.destinationMode || "tiktok";
  tiktokUrlInput.value = settings.tiktokUrl;
  instagramUrlInput.value = settings.instagramUrl;
  customDestinationUrlInput.value = settings.customDestinationUrl || "";
  debugModeInput.checked = settings.debugMode;
  pauseTikTokInput.checked = settings.pauseDestinationOnReturn;
  chatgptEnabledInput.checked = settings.aiSites.chatgpt.enabled !== false;
  codexEnabledInput.checked = settings.aiSites.codex.enabled !== false;
  claudeEnabledInput.checked = settings.aiSites.claude.enabled !== false;
  chatgptDesktopEnabledInput.checked = settings.aiApps.chatgptDesktop.enabled !== false;
  codexDesktopEnabledInput.checked = settings.aiApps.codexDesktop.enabled !== false;
}

async function load() {
  const settings = await getSettings();
  renderSettings(settings);
  saveStatus.textContent = "Loaded saved settings.";
}

async function handleSave() {
  const current = await getSettings();
  const nextSettings = {
    ...current,
    switchDelayMs: clampSetting(switchDelayInput.value, current.switchDelayMs, 0, 60000),
    finishSettleMs: clampSetting(finishSettleInput.value, current.finishSettleMs, 300, 700),
    switchBackDelayMs: clampSetting(switchBackDelayInput.value, current.switchBackDelayMs, 0, 60000),
    destinationMode: ["tiktok", "instagram", "custom"].includes(destinationSiteInput.value)
      ? destinationSiteInput.value
      : "tiktok",
    tiktokUrl: tiktokUrlInput.value.trim() || current.tiktokUrl,
    instagramUrl: instagramUrlInput.value.trim() || current.instagramUrl,
    customDestinationUrl: customDestinationUrlInput.value.trim(),
    debugMode: debugModeInput.checked,
    pauseDestinationOnReturn: pauseTikTokInput.checked,
    aiSites: {
      ...current.aiSites,
      chatgpt: {
        ...current.aiSites.chatgpt,
        enabled: chatgptEnabledInput.checked
      },
      codex: {
        ...current.aiSites.codex,
        enabled: codexEnabledInput.checked
      },
      claude: {
        ...current.aiSites.claude,
        enabled: claudeEnabledInput.checked
      }
    },
    aiApps: {
      ...current.aiApps,
      chatgptDesktop: {
        ...current.aiApps.chatgptDesktop,
        enabled: chatgptDesktopEnabledInput.checked
      },
      codexDesktop: {
        ...current.aiApps.codexDesktop,
        enabled: codexDesktopEnabledInput.checked
      }
    }
  };

  await saveSettings(nextSettings);
  renderSettings(nextSettings);
  saveStatus.textContent = `Saved at ${new Date().toLocaleTimeString()}.`;
}

saveButton.addEventListener("click", () => {
  handleSave().catch((error) => {
    console.error("[TikTokWhileChatGPT/options] Failed to save", error);
    saveStatus.textContent = error.message;
  });
});

load().catch((error) => {
  console.error("[TikTokWhileChatGPT/options] Failed to initialize", error);
  saveStatus.textContent = error.message;
});
