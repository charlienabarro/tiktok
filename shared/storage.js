import { DEFAULT_SETTINGS, STORAGE_KEY, mergeSettings } from "./constants.js";

export async function getSettings() {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  return mergeSettings(stored[STORAGE_KEY]);
}

export async function saveSettings(nextSettings) {
  const merged = mergeSettings(nextSettings);
  await chrome.storage.local.set({
    [STORAGE_KEY]: merged
  });
  return merged;
}

export async function patchSettings(partialSettings) {
  const current = await getSettings();
  const merged = mergeSettings({
    ...current,
    ...partialSettings,
    aiSites: {
      ...current.aiSites,
      ...(partialSettings.aiSites || {})
    },
    aiApps: {
      ...current.aiApps,
      ...(partialSettings.aiApps || {})
    }
  });

  await chrome.storage.local.set({
    [STORAGE_KEY]: merged
  });

  return merged;
}

export async function ensureDefaultSettings() {
  const current = await chrome.storage.local.get(STORAGE_KEY);
  if (!current[STORAGE_KEY]) {
    await chrome.storage.local.set({
      [STORAGE_KEY]: DEFAULT_SETTINGS
    });
  }
  return getSettings();
}
