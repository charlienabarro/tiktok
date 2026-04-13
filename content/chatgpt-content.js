(function () {
  if (window.__ttwcChatgptContentLoaded) {
    return;
  }
  window.__ttwcChatgptContentLoaded = true;

  const STORAGE_KEY = "settings";
  const SITE_ID = "chatgpt";
  const DEFAULT_SETTINGS = {
    enabled: false,
    finishSettleMs: 500,
    debugMode: false,
    aiSites: {
      chatgpt: {
        enabled: true
      }
    }
  };

  let settings = DEFAULT_SETTINGS;
  let eventChain = Promise.resolve();

  function mergeSettings(stored = {}) {
    return {
      ...DEFAULT_SETTINGS,
      ...stored,
      aiSites: {
        ...DEFAULT_SETTINGS.aiSites,
        ...(stored.aiSites || {}),
        chatgpt: {
          ...DEFAULT_SETTINGS.aiSites.chatgpt,
          ...((stored.aiSites && stored.aiSites.chatgpt) || {})
        }
      }
    };
  }

  function log(...args) {
    if (settings.debugMode) {
      console.log("[TikTokWhileChatGPT/chatgpt]", ...args);
    }
  }

  async function loadSettings() {
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    settings = mergeSettings(stored[STORAGE_KEY]);
  }

  async function sendEvent(payload) {
    eventChain = eventChain
      .then(() =>
        chrome.runtime.sendMessage({
          type: "ai-site-event",
          payload: {
            ...payload,
            site: SITE_ID
          }
        })
      )
      .catch((error) => {
        log("Failed to send ChatGPT event", payload, error.message);
      });

    await eventChain;
  }

  async function init() {
    await loadSettings();

    const detector = new window.ChatGptDetector({
      getFinishSettleMs: () => settings.finishSettleMs,
      isSiteEnabled: () => settings.enabled && settings.aiSites.chatgpt.enabled !== false,
      log,
      onEvent: sendEvent
    });

    detector.start();

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local" || !changes.settings) {
        return;
      }

      settings = mergeSettings(changes.settings.newValue);
      log("Settings refreshed in content script", settings);
    });
  }

  init().catch((error) => {
    console.error("[TikTokWhileChatGPT/chatgpt] Failed to initialize", error);
  });
})();
