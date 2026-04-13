export const STORAGE_KEY = "settings";

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: false,
  destinationMode: "tiktok",
  customDestinationUrl: "",
  switchDelayMs: 2000,
  finishSettleMs: 500,
  switchBackDelayMs: 0,
  tiktokUrl: "https://www.tiktok.com/foryou",
  instagramUrl: "https://www.instagram.com/",
  debugMode: false,
  pauseDestinationOnReturn: true,
  aiSites: {
    chatgpt: {
      enabled: true
    },
    codex: {
      enabled: true
    },
    claude: {
      enabled: true
    }
  },
  aiApps: {
    chatgptDesktop: {
      enabled: true
    },
    codexDesktop: {
      enabled: true
    }
  }
});

export const MESSAGE_TYPES = Object.freeze({
  AI_SITE_EVENT: "ai-site-event",
  GET_POPUP_STATE: "get-popup-state",
  RUN_TEST_SWITCH: "run-test-switch",
  TIKTOK_COMMAND: "tiktok-command",
  INSTAGRAM_COMMAND: "instagram-command"
});

export const AI_EVENT_TYPES = Object.freeze({
  PROMPT_SUBMITTED: "prompt-submitted",
  GENERATION_STARTED: "generation-started",
  GENERATION_PROGRESS: "generation-progress",
  GENERATION_FINISHED: "generation-finished"
});

export const AI_SITE_LABELS = Object.freeze({
  chatgpt: "ChatGPT",
  codex: "Codex",
  claude: "Claude"
});

export const AI_APP_LABELS = Object.freeze({
  chatgptDesktop: "ChatGPT app",
  codexDesktop: "Codex app"
});

export const DESTINATION_LABELS = Object.freeze({
  tiktok: "TikTok",
  instagram: "Instagram",
  custom: "Custom URL"
});

export const NATIVE_HOST = Object.freeze({
  name: "com.charlienabarro.tiktok_while_chatgpt_thinks.host",
  extensionId: "ekofmofdmfoakgcpnnempgpdnofglceo"
});

export const NATIVE_HOST_CONNECTION_STATES = Object.freeze({
  DISABLED: "disabled",
  CONNECTED: "connected",
  CONNECTING: "connecting",
  MISSING_HOST: "missing-host",
  DISCONNECTED: "disconnected",
  PERMISSION_MISSING: "permission-missing",
  APP_UNAVAILABLE: "app-unavailable",
  ERROR: "error"
});

export const BADGE_STATES = Object.freeze({
  OFF: {
    text: "OFF",
    color: "#4b5563"
  },
  WAIT: {
    text: "WAIT",
    color: "#d97706"
  },
  OUT: {
    text: "OUT",
    color: "#ef4444"
  },
  BACK: {
    text: "BACK",
    color: "#16a34a"
  },
  ERR: {
    text: "ERR",
    color: "#b91c1c"
  },
  CLEAR: {
    text: "",
    color: "#4b5563"
  }
});

export function mergeSettings(stored = {}) {
  const destinationMode = ["tiktok", "instagram", "custom"].includes(stored.destinationMode)
    ? stored.destinationMode
    : stored.destinationSite === "instagram"
      ? "instagram"
      : DEFAULT_SETTINGS.destinationMode;
  const pauseDestinationOnReturn =
    typeof stored.pauseDestinationOnReturn === "boolean"
      ? stored.pauseDestinationOnReturn
      : typeof stored.pauseTikTokOnReturn === "boolean"
        ? stored.pauseTikTokOnReturn
        : DEFAULT_SETTINGS.pauseDestinationOnReturn;

  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    destinationMode,
    pauseDestinationOnReturn,
    aiSites: {
      ...DEFAULT_SETTINGS.aiSites,
      ...(stored.aiSites || {}),
      chatgpt: {
        ...DEFAULT_SETTINGS.aiSites.chatgpt,
        ...((stored.aiSites && stored.aiSites.chatgpt) || {})
      },
      codex: {
        ...DEFAULT_SETTINGS.aiSites.codex,
        ...((stored.aiSites && stored.aiSites.codex) || {})
      },
      claude: {
        ...DEFAULT_SETTINGS.aiSites.claude,
        ...((stored.aiSites && stored.aiSites.claude) || {})
      }
    },
    aiApps: {
      ...DEFAULT_SETTINGS.aiApps,
      ...(stored.aiApps || {}),
      chatgptDesktop: {
        ...DEFAULT_SETTINGS.aiApps.chatgptDesktop,
        ...((stored.aiApps && stored.aiApps.chatgptDesktop) || {})
      },
      codexDesktop: {
        ...DEFAULT_SETTINGS.aiApps.codexDesktop,
        ...((stored.aiApps && stored.aiApps.codexDesktop) || {})
      }
    }
  };
}

export function clampSetting(value, fallback, min, max) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return fallback;
  }

  return Math.min(Math.max(Math.round(numeric), min), max);
}
