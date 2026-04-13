(function () {
  if (window.__ttwcClaudeContentLoaded) {
    return;
  }
  window.__ttwcClaudeContentLoaded = true;

  const STORAGE_KEY = "settings";
  const SITE_ID = "claude";
  const DEFAULT_SETTINGS = {
    enabled: false,
    finishSettleMs: 500,
    debugMode: false,
    aiSites: {
      claude: {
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
        claude: {
          ...DEFAULT_SETTINGS.aiSites.claude,
          ...((stored.aiSites && stored.aiSites.claude) || {})
        }
      }
    };
  }

  function log(...args) {
    if (settings.debugMode) {
      console.log("[TikTokWhileChatGPT/claude]", ...args);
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
        log("Failed to send Claude event", payload, error.message);
      });

    await eventChain;
  }

  async function init() {
    await loadSettings();

    const detector = new window.ClaudeDetector({
      getFinishSettleMs: () => settings.finishSettleMs,
      isSiteEnabled: () => settings.enabled && settings.aiSites.claude.enabled !== false,
      log,
      onEvent: sendEvent
    });

    detector.start();

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local" || !changes.settings) {
        return;
      }

      settings = mergeSettings(changes.settings.newValue);
      log("Settings refreshed in Claude content script", settings);
    });
  }

  init().catch((error) => {
    console.error("[TikTokWhileChatGPT/claude] Failed to initialize", error);
  });
})();
