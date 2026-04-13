import { DESTINATION_LABELS, MESSAGE_TYPES } from "../shared/constants.js";

const DESTINATION_HANDLERS = Object.freeze({
  tiktok: {
    mode: "tiktok",
    label: DESTINATION_LABELS.tiktok,
    queryPatterns: ["*://www.tiktok.com/*"],
    fallbackUrlSetting: "tiktokUrl",
    messageType: MESSAGE_TYPES.TIKTOK_COMMAND
  },
  instagram: {
    mode: "instagram",
    label: DESTINATION_LABELS.instagram,
    queryPatterns: ["*://www.instagram.com/*"],
    fallbackUrlSetting: "instagramUrl",
    messageType: MESSAGE_TYPES.INSTAGRAM_COMMAND
  },
  custom: {
    mode: "custom",
    label: DESTINATION_LABELS.custom,
    queryPatterns: [],
    fallbackUrlSetting: "customDestinationUrl",
    messageType: null
  }
});

export function normalizeDestinationMode(value) {
  return Object.hasOwn(DESTINATION_HANDLERS, value) ? value : "tiktok";
}

export function getDestinationHandler(mode) {
  return DESTINATION_HANDLERS[normalizeDestinationMode(mode)];
}

export function normalizeUrlForMatch(rawUrl) {
  if (!rawUrl) {
    return "";
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (_error) {
    return "";
  }

  if (!/^https?:$/.test(parsed.protocol)) {
    return "";
  }

  parsed.hash = "";
  parsed.username = "";
  parsed.password = "";
  parsed.search = "";

  if ((parsed.protocol === "https:" && parsed.port === "443") || (parsed.protocol === "http:" && parsed.port === "80")) {
    parsed.port = "";
  }

  const normalizedPath = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, "") || "/" : parsed.pathname;
  return `${parsed.origin}${normalizedPath}`;
}

export function createDestinationSnapshot(settings) {
  const mode = normalizeDestinationMode(settings.destinationMode);
  const handler = getDestinationHandler(mode);
  const rawUrl =
    mode === "custom"
      ? String(settings.customDestinationUrl || "").trim()
      : String(settings[handler.fallbackUrlSetting] || "").trim();
  const normalizedUrl = normalizeUrlForMatch(rawUrl);

  return {
    mode,
    label: handler.label,
    rawUrl,
    normalizedUrl,
    queryPatterns: handler.queryPatterns,
    messageType: handler.messageType
  };
}

export function isDestinationConfigured(snapshot) {
  if (!snapshot) {
    return false;
  }

  if (snapshot.mode === "custom") {
    return Boolean(snapshot.normalizedUrl);
  }

  return true;
}

export function tabMatchesDestination(snapshot, tab) {
  if (!snapshot || !tab?.url) {
    return false;
  }

  if (snapshot.mode === "tiktok") {
    return /^https:\/\/www\.tiktok\.com\//.test(tab.url);
  }

  if (snapshot.mode === "instagram") {
    return /^https:\/\/www\.instagram\.com\//.test(tab.url);
  }

  return normalizeUrlForMatch(tab.url) === snapshot.normalizedUrl;
}
