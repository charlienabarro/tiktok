(function () {
  if (window.__ttwcCodexContentLoaded) {
    return;
  }
  window.__ttwcCodexContentLoaded = true;

  const STORAGE_KEY = "settings";
  const SITE_ID = "codex";
  const DEFAULT_SETTINGS = {
    enabled: false,
    finishSettleMs: 500,
    debugMode: false,
    aiSites: {
      codex: {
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
        codex: {
          ...DEFAULT_SETTINGS.aiSites.codex,
          ...((stored.aiSites && stored.aiSites.codex) || {})
        }
      }
    };
  }

  function log(...args) {
    if (settings.debugMode) {
      console.log("[TikTokWhileChatGPT/codex]", ...args);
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
        log("Failed to send Codex event", payload, error.message);
      });

    await eventChain;
  }

  async function init() {
    await loadSettings();

    const detector = new window.CodexDetector({
      getFinishSettleMs: () => settings.finishSettleMs,
      isSiteEnabled: () => settings.enabled && settings.aiSites.codex.enabled !== false,
      log,
      onEvent: sendEvent
    });

    detector.start();

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local" || !changes.settings) {
        return;
      }

      settings = mergeSettings(changes.settings.newValue);
      log("Settings refreshed in Codex content script", settings);
    });
  }

  init().catch((error) => {
    console.error("[TikTokWhileChatGPT/codex] Failed to initialize", error);
  });
})();
