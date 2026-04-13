import {
  AI_APP_LABELS,
  AI_EVENT_TYPES,
  AI_SITE_LABELS,
  BADGE_STATES,
  MESSAGE_TYPES,
  NATIVE_HOST,
  NATIVE_HOST_CONNECTION_STATES
} from "../shared/constants.js";
import {
  createDestinationSnapshot,
  isDestinationConfigured,
  normalizeDestinationMode,
  tabMatchesDestination
} from "./destination-handlers.js";
import { ensureDefaultSettings, getSettings } from "../shared/storage.js";

const sessions = new Map();
let settingsCache = null;
let testCycle = null;
let sessionsHydrated = false;
let existingTabsInjected = false;
const SESSIONS_STORAGE_KEY = "activeSessions";
const RECENT_PROGRESS_GRACE_MS = 2500;

const NATIVE_APP_HELPER_IDS = Object.freeze({
  chatgptDesktop: "chatgpt-desktop",
  codexDesktop: "codex-desktop"
});

const HELPER_APP_TO_SETTING_APP = Object.freeze({
  "chatgpt-desktop": "chatgptDesktop",
  "codex-desktop": "codexDesktop"
});

const nativeHostState = {
  port: null,
  connectionState: NATIVE_HOST_CONNECTION_STATES.DISCONNECTED,
  helperVersion: null,
  lastError: "",
  reconnectTimer: null
};

const nativeAppStates = {
  chatgptDesktop: createNativeAppState(),
  codexDesktop: createNativeAppState()
};

function createNativeAppState() {
  return {
    appRunning: null,
    accessibilityTrusted: null,
    frontmost: null,
    activeWindowRef: null,
    lastMessageAt: 0
  };
}

function log(...args) {
  if (settingsCache?.debugMode) {
    console.log("[TikTokWhileChatGPT/background]", ...args);
  }
}

async function loadSettings() {
  settingsCache = await ensureDefaultSettings();
  return settingsCache;
}

function getSessionStorageArea() {
  return chrome.storage.session || chrome.storage.local;
}

function getBrowserSessionKey(tabId) {
  return `browser-${tabId}`;
}

function getNativeSessionKey(appId) {
  return `native-${String(appId).replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`;
}

function getAlarmName(type, sessionKey, submissionId) {
  return `ttwc:${type}:${sessionKey}:${submissionId}`;
}

function parseAlarmName(name) {
  const match = /^ttwc:(switch-away|switch-back):(browser-\d+|native-[a-z0-9-]+):(\d+)$/.exec(name);
  if (!match) {
    return null;
  }

  return {
    type: match[1],
    sessionKey: match[2],
    submissionId: Number(match[3])
  };
}

function getBadgeTabId(session) {
  return session.originType === "browser-tab" ? session.originTabId : undefined;
}

function getOriginLabel(session) {
  if (!session) {
    return "AI session";
  }

  if (session.originType === "native-app") {
    return AI_APP_LABELS[session.appId] || "Desktop app";
  }

  return AI_SITE_LABELS[session.site] || "AI site";
}

function getEnabledNativeAppIds() {
  return Object.keys(nativeAppStates).filter((appId) => settingsCache?.enabled && settingsCache?.aiApps?.[appId]?.enabled !== false);
}

function getHelperStatusText() {
  const enabledAppIds = getEnabledNativeAppIds();
  if (!enabledAppIds.length) {
    return "Desktop app support is disabled.";
  }

  if (nativeHostState.connectionState === NATIVE_HOST_CONNECTION_STATES.MISSING_HOST) {
    return "Desktop app helper not installed yet.";
  }

  if (nativeHostState.connectionState === NATIVE_HOST_CONNECTION_STATES.CONNECTING) {
    return "Connecting to the desktop app helper.";
  }

  if (nativeHostState.connectionState === NATIVE_HOST_CONNECTION_STATES.DISCONNECTED) {
    return "Desktop app helper disconnected.";
  }

  if (nativeHostState.connectionState === NATIVE_HOST_CONNECTION_STATES.ERROR) {
    return nativeHostState.lastError || "Desktop app helper hit an error.";
  }

  if (enabledAppIds.some((appId) => nativeAppStates[appId].accessibilityTrusted === false)) {
    return "Accessibility permission required for the desktop app helper.";
  }

  if (enabledAppIds.some((appId) => nativeAppStates[appId].appRunning)) {
    return "Desktop app helper connected.";
  }

  return "Desktop app helper connected. Open ChatGPT.app or Codex.app to use desktop support.";
}

function isSiteEnabled(site) {
  return settingsCache?.enabled && settingsCache?.aiSites?.[site]?.enabled !== false;
}

function isAppEnabled(appId) {
  return settingsCache?.enabled && settingsCache?.aiApps?.[appId]?.enabled !== false;
}

function getHelperAppId(appId) {
  return NATIVE_APP_HELPER_IDS[appId] || null;
}

function getSettingAppId(helperAppId) {
  return HELPER_APP_TO_SETTING_APP[helperAppId] || null;
}

function createSessionDestinationSnapshot(modeOverride) {
  const snapshot = createDestinationSnapshot({
    ...settingsCache,
    ...(modeOverride ? { destinationMode: normalizeDestinationMode(modeOverride) } : {})
  });
  return snapshot;
}

function normalizeSession(sessionKey, session) {
  const destinationMode =
    session.destinationSnapshot?.mode ||
    session.destinationMode ||
    session.destinationSite ||
    settingsCache?.destinationMode;
  const destinationSnapshot =
    session.destinationSnapshot ||
    createDestinationSnapshot({
      ...settingsCache,
      destinationMode: normalizeDestinationMode(destinationMode)
    });

  return {
    sessionKey,
    originType: session.originType === "native-app" ? "native-app" : "browser-tab",
    site: session.site || "chatgpt",
    appId: session.appId || null,
    helperApp: session.helperApp || getHelperAppId(session.appId),
    originTabId: session.originTabId ?? session.tabId ?? null,
    originWindowId: session.originWindowId ?? null,
    originUrl: session.originUrl ?? null,
    windowRef: session.windowRef ?? null,
    submissionId: Number(session.submissionId) || 0,
    submittedAt: Number(session.submittedAt) || Date.now(),
    awaitingStart: Boolean(session.awaitingStart),
    isGenerating: Boolean(session.isGenerating),
    switchedAway: Boolean(session.switchedAway),
    returnPending: Boolean(session.returnPending),
    lastProgressAt: Number(session.lastProgressAt) || 0,
    lastFinishDetectedAt: Number(session.lastFinishDetectedAt) || 0,
    destinationSnapshot,
    destinationTabId: session.destinationTabId ?? session.tiktokTabId ?? null,
    destinationWindowId: session.destinationWindowId ?? session.tiktokWindowId ?? null
  };
}

function serializeSessions() {
  return Array.from(sessions.entries()).map(([sessionKey, session]) => [sessionKey, session]);
}

async function persistSessions() {
  await getSessionStorageArea().set({
    [SESSIONS_STORAGE_KEY]: serializeSessions()
  });
}

async function hydrateSessions() {
  if (sessionsHydrated) {
    return;
  }

  sessionsHydrated = true;
  const stored = await getSessionStorageArea().get(SESSIONS_STORAGE_KEY);
  const entries = Array.isArray(stored[SESSIONS_STORAGE_KEY]) ? stored[SESSIONS_STORAGE_KEY] : [];
  sessions.clear();

  for (const [sessionKey, session] of entries) {
    sessions.set(String(sessionKey), normalizeSession(String(sessionKey), session));
  }
}

async function setBadge(stateKey, tabId) {
  const state = BADGE_STATES[stateKey] || BADGE_STATES.CLEAR;
  await chrome.action.setBadgeBackgroundColor({
    ...(typeof tabId === "number" ? { tabId } : {}),
    color: state.color
  });
  await chrome.action.setBadgeText({
    ...(typeof tabId === "number" ? { tabId } : {}),
    text: state.text
  });
}

async function markSessionError(sessionKey, reason, message) {
  const session = sessions.get(sessionKey);
  if (!session) {
    return;
  }

  log("Session error", { sessionKey, reason, message });
  await setBadge("ERR", getBadgeTabId(session));
  await clearSession(sessionKey, reason);
}

async function clearSession(sessionKey, reason = "unknown") {
  const session = sessions.get(sessionKey);
  if (!session) {
    return;
  }

  log("Clearing session", { sessionKey, submissionId: session.submissionId, reason });
  await chrome.alarms.clear(getAlarmName("switch-away", session.sessionKey, session.submissionId));
  await chrome.alarms.clear(getAlarmName("switch-back", session.sessionKey, session.submissionId));
  sessions.delete(sessionKey);
  await persistSessions();
  await setBadge("CLEAR", getBadgeTabId(session));
}

async function cancelAllSessions(reason = "disabled") {
  const sessionKeys = Array.from(sessions.keys());
  for (const sessionKey of sessionKeys) {
    await clearSession(sessionKey, reason);
  }
}

async function focusBrowserTab(windowId, tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    await chrome.windows.update(tab.windowId || windowId, {
      focused: true
    });
    await chrome.tabs.update(tabId, {
      active: true
    });
    return true;
  } catch (error) {
    log("Failed to focus browser tab", { tabId, windowId, error: error.message });
    return false;
  }
}

function updateNativeAppState(appId, patch) {
  if (!nativeAppStates[appId]) {
    return;
  }

  Object.assign(nativeAppStates[appId], patch, {
    lastMessageAt: Date.now()
  });
}

function clearNativeHostReconnect() {
  if (nativeHostState.reconnectTimer) {
    clearTimeout(nativeHostState.reconnectTimer);
    nativeHostState.reconnectTimer = null;
  }
}

function scheduleNativeHostReconnect() {
  clearNativeHostReconnect();
  nativeHostState.reconnectTimer = setTimeout(() => {
    nativeHostState.reconnectTimer = null;
    startNativeHostConnectionIfNeeded().catch((error) => {
      log("Native host reconnect failed", error.message);
    });
  }, 3000);
}

function sendNativeHostCommand(command, payload = {}) {
  if (!nativeHostState.port) {
    return false;
  }

  try {
    nativeHostState.port.postMessage({
      type: "command",
      command,
      payload
    });
    return true;
  } catch (error) {
    log("Failed to post native host command", { command, error: error.message });
    nativeHostState.connectionState = NATIVE_HOST_CONNECTION_STATES.ERROR;
    nativeHostState.lastError = error.message;
    return false;
  }
}

async function activateChromeForNativeSwitch() {
  const sent = sendNativeHostCommand("activate-chrome");
  if (!sent) {
    log("Failed to activate Chrome because helper port was unavailable.");
    return false;
  }

  await new Promise((resolve) => setTimeout(resolve, 180));
  return true;
}

async function sendDestinationCommand(tabId, destinationSnapshot, command, attempt = 1) {
  if (!tabId || !destinationSnapshot?.messageType) {
    return false;
  }

  try {
    const response = await chrome.tabs.sendMessage(tabId, {
      type: destinationSnapshot.messageType,
      command
    });
    if (response?.ok) {
      return true;
    }

    log(`${destinationSnapshot.label} command reported failure`, { tabId, command, response });
  } catch (error) {
    log(`${destinationSnapshot.label} command send failed`, { tabId, command, attempt, error: error.message });
  }

  if (attempt >= 5) {
    return false;
  }

  await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
  return sendDestinationCommand(tabId, destinationSnapshot, command, attempt + 1);
}

async function findExistingDestinationTab(destinationSnapshot) {
  if (!destinationSnapshot) {
    return null;
  }

  let tabs = [];
  if (destinationSnapshot.mode === "custom") {
    tabs = await chrome.tabs.query({});
  } else {
    tabs = await chrome.tabs.query({
      url: destinationSnapshot.queryPatterns
    });
  }

  return tabs.find((tab) => tabMatchesDestination(destinationSnapshot, tab) && !tab.discarded) ||
    tabs.find((tab) => tabMatchesDestination(destinationSnapshot, tab)) ||
    null;
}

async function getOrCreateDestinationTab(destinationSnapshot) {
  if (!isDestinationConfigured(destinationSnapshot)) {
    return null;
  }

  const existing = await findExistingDestinationTab(destinationSnapshot);
  if (existing) {
    return existing;
  }

  return chrome.tabs.create({
    url: destinationSnapshot.rawUrl,
    active: false
  });
}

async function injectScriptsForTabs(tabs, files) {
  for (const tab of tabs) {
    if (!tab.id || tab.url?.startsWith("chrome://")) {
      continue;
    }

    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files
      });
    } catch (error) {
      log("Failed to inject scripts into existing tab", {
        tabId: tab.id,
        files,
        error: error.message
      });
    }
  }
}

async function injectContentScriptsIntoExistingTabs() {
  const chatTabs = (await chrome.tabs.query({ url: ["https://chatgpt.com/*", "https://chat.openai.com/*"] })).filter(
    (tab) => !tab.url?.startsWith("https://chatgpt.com/codex")
  );
  const codexTabs = await chrome.tabs.query({ url: ["https://chatgpt.com/codex*"] });
  const claudeTabs = await chrome.tabs.query({ url: ["https://claude.ai/*"] });
  const tiktokTabs = await chrome.tabs.query({ url: ["https://www.tiktok.com/*"] });
  const instagramTabs = await chrome.tabs.query({ url: ["https://www.instagram.com/*"] });

  await injectScriptsForTabs(chatTabs, [
    "content/detector-core.js",
    "content/chatgpt-detector.js",
    "content/chatgpt-content.js"
  ]);
  await injectScriptsForTabs(codexTabs, [
    "content/detector-core.js",
    "content/codex-detector.js",
    "content/codex-content.js"
  ]);
  await injectScriptsForTabs(claudeTabs, [
    "content/detector-core.js",
    "content/claude-detector.js",
    "content/claude-content.js"
  ]);
  await injectScriptsForTabs(tiktokTabs, ["content/tiktok-content.js"]);
  await injectScriptsForTabs(instagramTabs, ["content/instagram-content.js"]);
}

function shouldSwitchAway(session) {
  const now = Date.now();
  const hasRecentProgress = now - (session.lastProgressAt || 0) < RECENT_PROGRESS_GRACE_MS;
  return session.isGenerating || session.awaitingStart || hasRecentProgress;
}

async function switchToDestination(session) {
  if (!settingsCache.enabled || session.switchedAway) {
    return;
  }

  if (!isDestinationConfigured(session.destinationSnapshot)) {
    await markSessionError(session.sessionKey, "invalid-destination", "Custom destination URL required.");
    return;
  }

  try {
    const destinationTab = await getOrCreateDestinationTab(session.destinationSnapshot);
    if (!destinationTab?.id) {
      await markSessionError(session.sessionKey, "destination-unavailable", "Destination tab unavailable.");
      return;
    }

    session.switchedAway = true;
    session.destinationTabId = destinationTab.id;
    session.destinationWindowId = destinationTab.windowId;
    await persistSessions();
    await setBadge("OUT", getBadgeTabId(session));

    if (session.originType === "native-app") {
      await activateChromeForNativeSwitch();
    }

    await focusBrowserTab(destinationTab.windowId, destinationTab.id);

    const played = await sendDestinationCommand(destinationTab.id, session.destinationSnapshot, "play");
    if (!played && session.destinationSnapshot.messageType) {
      log(`${session.destinationSnapshot.label} play could not be guaranteed`, {
        destinationTabId: destinationTab.id
      });
    }
  } catch (error) {
    await markSessionError(session.sessionKey, "switch-away-failed", error.message);
  }
}

async function scheduleSwitchBack(session) {
  session.returnPending = true;
  await persistSessions();
  await setBadge("BACK", getBadgeTabId(session));

  if ((settingsCache.switchBackDelayMs || 0) <= 0) {
    await switchBackToOrigin(session);
    return;
  }

  await chrome.alarms.create(getAlarmName("switch-back", session.sessionKey, session.submissionId), {
    when: Date.now() + settingsCache.switchBackDelayMs
  });
}

async function switchBackToOrigin(session) {
  try {
    if (settingsCache.pauseDestinationOnReturn && session.destinationTabId) {
      const paused = await sendDestinationCommand(session.destinationTabId, session.destinationSnapshot, "pause");
      if (!paused && session.destinationSnapshot.messageType) {
        log("Destination pause could not be guaranteed", {
          destinationTabId: session.destinationTabId,
          destination: session.destinationSnapshot.label
        });
      }
    }

    if (session.originType === "browser-tab") {
      if (!session.originTabId) {
        await markSessionError(session.sessionKey, "missing-origin-tab", "Origin tab missing during switch-back.");
        return;
      }

      const focused = await focusBrowserTab(session.originWindowId, session.originTabId);
      if (!focused) {
        await markSessionError(session.sessionKey, "origin-tab-unavailable", "Origin browser tab unavailable.");
        return;
      }
    } else {
      const sent = sendNativeHostCommand("focus-native-app-window", {
        app: session.helperApp,
        windowRef: session.windowRef || null
      });
      if (!sent) {
        await markSessionError(session.sessionKey, "native-focus-failed", "Desktop app helper unavailable.");
        return;
      }
    }
  } finally {
    await clearSession(session.sessionKey, "completed");
  }
}

async function startBrowserSession(tab, payload) {
  if (!isSiteEnabled(payload.site)) {
    return;
  }

  const sessionKey = getBrowserSessionKey(tab.id);
  await clearSession(sessionKey, "superseded");

  const session = {
    sessionKey,
    originType: "browser-tab",
    site: payload.site,
    originTabId: tab.id,
    originWindowId: tab.windowId,
    originUrl: tab.url,
    submissionId: payload.submissionId,
    submittedAt: Date.now(),
    awaitingStart: true,
    isGenerating: false,
    switchedAway: false,
    returnPending: false,
    lastProgressAt: Date.now(),
    lastFinishDetectedAt: 0,
    destinationSnapshot: createSessionDestinationSnapshot(),
    destinationTabId: null,
    destinationWindowId: null
  };

  sessions.set(sessionKey, session);
  await persistSessions();
  await setBadge("WAIT", session.originTabId);
  await chrome.alarms.create(getAlarmName("switch-away", session.sessionKey, payload.submissionId), {
    when: Date.now() + settingsCache.switchDelayMs
  });
}

async function startNativeAppSession(payload) {
  const appId = getSettingAppId(payload.app);
  if (!appId || !isAppEnabled(appId)) {
    return;
  }

  const sessionKey = getNativeSessionKey(appId);
  await clearSession(sessionKey, "superseded");

  const session = {
    sessionKey,
    originType: "native-app",
    appId,
    helperApp: payload.app,
    windowRef: payload.windowRef || null,
    submissionId: payload.submissionId,
    submittedAt: Date.now(),
    awaitingStart: true,
    isGenerating: false,
    switchedAway: false,
    returnPending: false,
    lastProgressAt: Date.now(),
    lastFinishDetectedAt: 0,
    destinationSnapshot: createSessionDestinationSnapshot(),
    destinationTabId: null,
    destinationWindowId: null
  };

  sessions.set(sessionKey, session);
  await persistSessions();
  await setBadge("WAIT");
  await chrome.alarms.create(getAlarmName("switch-away", session.sessionKey, payload.submissionId), {
    when: Date.now() + settingsCache.switchDelayMs
  });
}

async function ensureNativeSessionForGenerationEvent(payload) {
  const appId = getSettingAppId(payload.app);
  if (!appId || !isAppEnabled(appId)) {
    return null;
  }

  const sessionKey = getNativeSessionKey(appId);
  const existingSession = sessions.get(sessionKey);
  if (existingSession && existingSession.submissionId === payload.submissionId) {
    return sessionKey;
  }

  await startNativeAppSession(payload);
  const session = sessions.get(sessionKey);
  if (session) {
    session.awaitingStart = false;
    session.isGenerating = true;
    session.lastProgressAt = Date.now();
    if (payload.windowRef) {
      session.windowRef = payload.windowRef;
    }
    await persistSessions();
  }
  return sessionKey;
}

async function handleGenerationStarted(sessionKey, payload, senderTab) {
  const session = sessions.get(sessionKey);
  if (!session || payload.submissionId !== session.submissionId) {
    return;
  }

  session.awaitingStart = false;
  session.isGenerating = true;
  session.lastProgressAt = Date.now();
  if (senderTab) {
    session.originWindowId = senderTab.windowId;
    session.originUrl = senderTab.url;
  }
  if (session.originType === "native-app" && payload.windowRef) {
    session.windowRef = payload.windowRef;
  }
  await persistSessions();
}

async function handleGenerationProgress(sessionKey, payload, senderTab) {
  const session = sessions.get(sessionKey);
  if (!session || payload.submissionId !== session.submissionId) {
    return;
  }

  session.awaitingStart = false;
  session.isGenerating = true;
  session.lastProgressAt = Date.now();
  if (senderTab) {
    session.originWindowId = senderTab.windowId;
    session.originUrl = senderTab.url;
  }
  if (session.originType === "native-app" && payload.windowRef) {
    session.windowRef = payload.windowRef;
  }
  await persistSessions();
}

async function handleGenerationFinished(sessionKey, payload, senderTab) {
  const session = sessions.get(sessionKey);
  if (!session || payload.submissionId !== session.submissionId) {
    return;
  }

  session.awaitingStart = false;
  session.isGenerating = false;
  session.returnPending = session.switchedAway;
  session.lastFinishDetectedAt = Date.now();
  if (senderTab) {
    session.originWindowId = senderTab.windowId;
    session.originUrl = senderTab.url;
  }
  if (session.originType === "native-app" && payload.windowRef) {
    session.windowRef = payload.windowRef;
  }
  await persistSessions();

  if (!session.switchedAway) {
    await clearSession(sessionKey, "finished-before-switch-away");
    return;
  }

  await scheduleSwitchBack(session);
}

function handleNativeHelperEvent(payload) {
  const appId = getSettingAppId(payload.app);
  if (!appId) {
    return;
  }

  const sessionKey = getNativeSessionKey(appId);

  if (payload.event === "app-unavailable") {
    updateNativeAppState(appId, {
      appRunning: false
    });
    clearSession(sessionKey, "native-app-unavailable").catch((error) => {
      log("Failed to clear native session", error.message);
    });
    return;
  }

  if (payload.event === "permission-missing") {
    updateNativeAppState(appId, {
      accessibilityTrusted: false
    });
    clearSession(sessionKey, "native-app-permission-missing").catch((error) => {
      log("Failed to clear native session", error.message);
    });
    return;
  }

  if (!isAppEnabled(appId)) {
    return;
  }

  if (payload.event === AI_EVENT_TYPES.PROMPT_SUBMITTED) {
    startNativeAppSession(payload).catch((error) => {
      log("Failed to start native app session", error.message);
    });
    return;
  }

  if (payload.event === AI_EVENT_TYPES.GENERATION_STARTED) {
    ensureNativeSessionForGenerationEvent(payload)
      .then((resolvedSessionKey) => {
        if (!resolvedSessionKey) {
          return;
        }
        return handleGenerationStarted(resolvedSessionKey, payload);
      })
      .catch((error) => {
        log("Failed to mark native generation started", error.message);
      });
    return;
  }

  if (payload.event === AI_EVENT_TYPES.GENERATION_PROGRESS) {
    ensureNativeSessionForGenerationEvent(payload)
      .then((resolvedSessionKey) => {
        if (!resolvedSessionKey) {
          return;
        }
        return handleGenerationProgress(resolvedSessionKey, payload);
      })
      .catch((error) => {
        log("Failed to mark native generation progress", error.message);
      });
    return;
  }

  if (payload.event === AI_EVENT_TYPES.GENERATION_FINISHED) {
    handleGenerationFinished(sessionKey, payload).catch((error) => {
      log("Failed to mark native generation finished", error.message);
    });
  }
}

function handleNativeHostMessage(message) {
  log("Native host message", message);

  if (message.type === "hello") {
    nativeHostState.connectionState = NATIVE_HOST_CONNECTION_STATES.CONNECTED;
    nativeHostState.helperVersion = message.payload?.helperVersion || null;
    nativeHostState.lastError = "";
    return;
  }

  if (message.type === "app-status") {
    const payload = message.payload || {};
    const appId = getSettingAppId(payload.app);
    if (!appId) {
      return;
    }

    nativeHostState.connectionState = NATIVE_HOST_CONNECTION_STATES.CONNECTED;
    nativeHostState.helperVersion = payload.helperVersion || nativeHostState.helperVersion;
    nativeHostState.lastError = "";
    updateNativeAppState(appId, {
      appRunning: payload.appRunning,
      accessibilityTrusted: payload.accessibilityTrusted,
      frontmost: payload.frontmost,
      activeWindowRef: payload.windowRef || null
    });
    return;
  }

  if (message.type === "app-event") {
    handleNativeHelperEvent(message.payload || {});
    return;
  }

  if (message.type === "command-response") {
    const payload = message.payload || {};
    if ((message.command === "focus-native-app-window" || message.command === "activate-chrome") && payload.ok === false) {
      nativeHostState.lastError = payload.message || nativeHostState.lastError;
    }
    return;
  }

  if (message.type === "error") {
    nativeHostState.connectionState = NATIVE_HOST_CONNECTION_STATES.ERROR;
    nativeHostState.lastError = message.payload?.message || "Native helper returned an error.";
  }
}

function handleNativeHostDisconnect() {
  const disconnectMessage = chrome.runtime.lastError?.message || "";
  clearNativeHostReconnect();
  nativeHostState.port = null;
  nativeHostState.helperVersion = null;
  nativeHostState.lastError = disconnectMessage;

  if (!settingsCache?.enabled || !getEnabledNativeAppIds().length) {
    nativeHostState.connectionState = NATIVE_HOST_CONNECTION_STATES.DISABLED;
    return;
  }

  if (disconnectMessage.includes("Specified native messaging host not found")) {
    nativeHostState.connectionState = NATIVE_HOST_CONNECTION_STATES.MISSING_HOST;
    return;
  }

  nativeHostState.connectionState = NATIVE_HOST_CONNECTION_STATES.DISCONNECTED;
  for (const session of Array.from(sessions.values())) {
    if (session.originType === "native-app") {
      clearSession(session.sessionKey, "native-helper-disconnected").catch((error) => {
        log("Failed to clear native session after helper disconnect", error.message);
      });
    }
  }
  scheduleNativeHostReconnect();
}

async function startNativeHostConnectionIfNeeded() {
  if (!settingsCache?.enabled || !getEnabledNativeAppIds().length) {
    clearNativeHostReconnect();
    if (nativeHostState.port) {
      nativeHostState.port.disconnect();
      nativeHostState.port = null;
    }
    nativeHostState.connectionState = NATIVE_HOST_CONNECTION_STATES.DISABLED;
    nativeHostState.lastError = "";
    for (const appId of Object.keys(nativeAppStates)) {
      nativeAppStates[appId] = createNativeAppState();
    }
    return;
  }

  if (nativeHostState.port || nativeHostState.connectionState === NATIVE_HOST_CONNECTION_STATES.CONNECTING) {
    return;
  }

  nativeHostState.connectionState = NATIVE_HOST_CONNECTION_STATES.CONNECTING;
  nativeHostState.lastError = "";

  try {
    const port = chrome.runtime.connectNative(NATIVE_HOST.name);
    nativeHostState.port = port;
    port.onMessage.addListener(handleNativeHostMessage);
    port.onDisconnect.addListener(handleNativeHostDisconnect);
    sendNativeHostCommand("ping");
    sendNativeHostCommand("get-app-status");
  } catch (error) {
    nativeHostState.connectionState = NATIVE_HOST_CONNECTION_STATES.ERROR;
    nativeHostState.lastError = error.message;
  }
}

async function ensureWorkerReady() {
  if (!settingsCache) {
    await loadSettings();
  }

  await hydrateSessions();

  if (!existingTabsInjected) {
    await injectContentScriptsIntoExistingTabs();
    existingTabsInjected = true;
  }

  await startNativeHostConnectionIfNeeded();
}

function getPopupStatusText() {
  if (!settingsCache?.enabled) {
    return "Feature is disabled.";
  }

  const selectedSnapshot = createSessionDestinationSnapshot();
  if (selectedSnapshot.mode === "custom" && !isDestinationConfigured(selectedSnapshot)) {
    return "Custom destination URL required before switching away.";
  }

  if (testCycle) {
    return "Running test switch.";
  }

  const activeSessions = Array.from(sessions.values());
  if (activeSessions.some((session) => session.returnPending || session.switchedAway)) {
    const activeSession = activeSessions.find((session) => session.returnPending || session.switchedAway);
    return `Watching ${activeSession.destinationSnapshot.label} while ${getOriginLabel(activeSession)} finishes.`;
  }

  if (activeSessions.length > 0) {
    const activeSession = activeSessions[activeSessions.length - 1];
    return `Waiting to see if ${getOriginLabel(activeSession)} keeps generating.`;
  }

  return "Armed and waiting for ChatGPT, Codex, Claude, or the desktop apps.";
}

async function runTestSwitch() {
  await ensureWorkerReady();
  const [activeTab] = await chrome.tabs.query({
    active: true,
    currentWindow: true
  });

  if (!activeTab?.id) {
    return {
      ok: false,
      message: "No active tab found for test switch."
    };
  }

  if (testCycle) {
    return {
      ok: false,
      message: "A test switch is already running."
    };
  }

  const destinationSnapshot = createSessionDestinationSnapshot();
  if (!isDestinationConfigured(destinationSnapshot)) {
    return {
      ok: false,
      message: "Enter a valid custom destination URL first."
    };
  }

  const destinationTab = await getOrCreateDestinationTab(destinationSnapshot);
  if (!destinationTab?.id) {
    return {
      ok: false,
      message: "Could not open the selected destination."
    };
  }

  testCycle = {
    originTabId: activeTab.id,
    originWindowId: activeTab.windowId,
    destinationTabId: destinationTab.id,
    timeoutId: setTimeout(async () => {
      try {
        if (settingsCache.pauseDestinationOnReturn && destinationTab.id) {
          await sendDestinationCommand(destinationTab.id, destinationSnapshot, "pause");
        }
        await focusBrowserTab(activeTab.windowId, activeTab.id);
      } finally {
        testCycle = null;
      }
    }, 2000)
  };

  await focusBrowserTab(destinationTab.windowId, destinationTab.id);
  await sendDestinationCommand(destinationTab.id, destinationSnapshot, "play");

  return {
    ok: true,
    message: `Switched to ${destinationSnapshot.label} for a short test.`
  };
}

chrome.runtime.onInstalled.addListener(async () => {
  await ensureWorkerReady();
  await setBadge("OFF");
});

chrome.runtime.onStartup.addListener(async () => {
  await ensureWorkerReady();
  await setBadge(settingsCache.enabled ? "CLEAR" : "OFF");
});

chrome.storage.onChanged.addListener(async (changes, areaName) => {
  if (areaName !== "local" || !changes.settings) {
    return;
  }

  await ensureWorkerReady();
  settingsCache = await getSettings();

  if (!settingsCache.enabled) {
    await cancelAllSessions("disabled");
    await setBadge("OFF");
    return;
  }

  await startNativeHostConnectionIfNeeded();
  await setBadge("CLEAR");
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  await ensureWorkerReady();
  const sessionKey = getBrowserSessionKey(tabId);
  if (sessions.has(sessionKey)) {
    await clearSession(sessionKey, "origin-tab-closed");
    return;
  }

  for (const session of sessions.values()) {
    if (session.destinationTabId === tabId) {
      session.destinationTabId = null;
      session.destinationWindowId = null;
      await persistSessions();
    }
  }
});

chrome.tabs.onAttached.addListener(async (tabId, attachInfo) => {
  await ensureWorkerReady();
  const sessionKey = getBrowserSessionKey(tabId);
  const session = sessions.get(sessionKey);
  if (session) {
    session.originWindowId = attachInfo.newWindowId;
    await persistSessions();
  }

  for (const candidate of sessions.values()) {
    if (candidate.destinationTabId === tabId) {
      candidate.destinationWindowId = attachInfo.newWindowId;
      await persistSessions();
      break;
    }
  }
});

chrome.tabs.onDetached.addListener(async (tabId) => {
  await ensureWorkerReady();
  const sessionKey = getBrowserSessionKey(tabId);
  const session = sessions.get(sessionKey);
  if (session) {
    session.originWindowId = null;
    await persistSessions();
  }

  for (const candidate of sessions.values()) {
    if (candidate.destinationTabId === tabId) {
      candidate.destinationWindowId = null;
      await persistSessions();
      break;
    }
  }
});

chrome.windows.onRemoved.addListener(async (windowId) => {
  await ensureWorkerReady();
  for (const session of Array.from(sessions.values())) {
    if (session.originType === "browser-tab" && session.originWindowId === windowId) {
      await clearSession(session.sessionKey, "origin-window-closed");
      continue;
    }

    if (session.destinationWindowId === windowId) {
      session.destinationWindowId = null;
      session.destinationTabId = null;
      await persistSessions();
    }
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  await ensureWorkerReady();
  const sessionKey = getBrowserSessionKey(tabId);
  if (changeInfo.status === "loading" && sessions.has(sessionKey)) {
    await clearSession(sessionKey, "origin-tab-refresh");
    return;
  }

  if (sessions.has(sessionKey)) {
    const session = sessions.get(sessionKey);
    session.originWindowId = tab.windowId;
    session.originUrl = tab.url;
    await persistSessions();
  }

  for (const session of sessions.values()) {
    if (session.destinationTabId === tabId) {
      session.destinationWindowId = tab.windowId;
      await persistSessions();
      break;
    }
  }
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  await ensureWorkerReady();
  const parsed = parseAlarmName(alarm.name);
  if (!parsed) {
    return;
  }

  const session = sessions.get(parsed.sessionKey);
  if (!session || session.submissionId !== parsed.submissionId) {
    return;
  }

  if (parsed.type === "switch-away") {
    if (!session.switchedAway && shouldSwitchAway(session)) {
      await switchToDestination(session);
      return;
    }

    if (!session.switchedAway) {
      await clearSession(session.sessionKey, "finished-before-switch-away");
      return;
    }

    await setBadge("CLEAR", getBadgeTabId(session));
    return;
  }

  if (parsed.type === "switch-back") {
    await switchBackToOrigin(session);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    await ensureWorkerReady();

    if (message.type === MESSAGE_TYPES.AI_SITE_EVENT || message.type === "chatgpt-event") {
      const tab = sender.tab;
      if (!tab || typeof tab.id !== "number") {
        sendResponse({ ok: false });
        return;
      }

      const payload = message.payload || {};
      const site = payload.site || "chatgpt";
      const sessionKey = getBrowserSessionKey(tab.id);

      if (payload.event === AI_EVENT_TYPES.PROMPT_SUBMITTED) {
        await startBrowserSession(tab, { ...payload, site });
      } else if (payload.event === AI_EVENT_TYPES.GENERATION_STARTED) {
        await handleGenerationStarted(sessionKey, payload, tab);
      } else if (payload.event === AI_EVENT_TYPES.GENERATION_PROGRESS) {
        await handleGenerationProgress(sessionKey, payload, tab);
      } else if (payload.event === AI_EVENT_TYPES.GENERATION_FINISHED) {
        await handleGenerationFinished(sessionKey, payload, tab);
      }

      sendResponse({ ok: true });
      return;
    }

    if (message.type === MESSAGE_TYPES.GET_POPUP_STATE) {
      sendResponse({
        ok: true,
        settings: settingsCache,
        statusText: getPopupStatusText(),
        helperStatusText: getHelperStatusText(),
        helperConnectionState: nativeHostState.connectionState,
        helperVersion: nativeHostState.helperVersion,
        activeSessionCount: sessions.size,
        testActive: Boolean(testCycle)
      });
      return;
    }

    if (message.type === MESSAGE_TYPES.RUN_TEST_SWITCH) {
      sendResponse(await runTestSwitch());
      return;
    }

    sendResponse({ ok: false, message: "Unknown message type." });
  })().catch((error) => {
    console.error("[TikTokWhileChatGPT/background] Message handling failed", error);
    sendResponse({ ok: false, message: error.message });
  });

  return true;
});

async function initializeWorker() {
  await ensureWorkerReady();
  await setBadge(settingsCache.enabled ? "CLEAR" : "OFF");
}

initializeWorker().catch((error) => {
  console.error("[TikTokWhileChatGPT/background] Failed to initialize worker", error);
});
