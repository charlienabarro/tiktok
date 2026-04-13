(function () {
  if (window.__ttwcInstagramContentLoaded) {
    return;
  }
  window.__ttwcInstagramContentLoaded = true;

  const STORAGE_KEY = "settings";
  const DEFAULT_SETTINGS = {
    debugMode: false
  };
  const MESSAGE_TYPE = "instagram-command";

  let settings = DEFAULT_SETTINGS;

  function log(...args) {
    if (settings.debugMode) {
      console.log("[TikTokWhileChatGPT/instagram]", ...args);
    }
  }

  async function loadSettings() {
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    settings = {
      ...DEFAULT_SETTINGS,
      ...(stored[STORAGE_KEY] || {})
    };
  }

  function getVisibleArea(video) {
    const rect = video.getBoundingClientRect();
    const width = Math.max(0, Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0));
    const height = Math.max(0, Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0));
    return width * height;
  }

  function findPrimaryVideo() {
    const videos = Array.from(document.querySelectorAll("video"));
    if (!videos.length) {
      return null;
    }

    return videos
      .map((video) => ({ video, visibleArea: getVisibleArea(video) }))
      .sort((left, right) => right.visibleArea - left.visibleArea)[0]
      ?.video;
  }

  function clickLikeUser(element) {
    if (!element) {
      return;
    }

    const events = ["pointerdown", "mousedown", "mouseup", "click"];
    for (const type of events) {
      element.dispatchEvent(
        new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          view: window
        })
      );
    }
  }

  function findButtonByLabel(labels) {
    const buttons = Array.from(document.querySelectorAll("button, div[role='button']"));
    return buttons.find((button) => {
      const combined = [
        button.getAttribute("aria-label"),
        button.getAttribute("title"),
        button.textContent
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

      return labels.some((label) => combined.includes(label));
    });
  }

  async function attemptPlay() {
    const video = findPrimaryVideo();
    if (!video) {
      log("No Instagram video element found to play");
      return {
        ok: false,
        message: "No video found."
      };
    }

    try {
      await video.play();
      if (!video.paused) {
        return {
          ok: true
        };
      }
    } catch (error) {
      log("Direct video.play() failed", error.message);
    }

    clickLikeUser(video);
    clickLikeUser(findButtonByLabel(["play", "resume", "watch again", "unmute"]));

    try {
      await video.play();
    } catch (error) {
      log("Fallback video.play() still failed", error.message);
    }

    if (!video.paused) {
      return {
        ok: true
      };
    }

    return {
      ok: false,
      message: "Autoplay restrictions prevented playback."
    };
  }

  function attemptPause() {
    const video = findPrimaryVideo();
    if (!video) {
      return {
        ok: false,
        message: "No video found."
      };
    }

    try {
      video.pause();
    } catch (error) {
      log("Direct pause failed", error.message);
    }

    if (video.paused) {
      return {
        ok: true
      };
    }

    clickLikeUser(findButtonByLabel(["pause"]));

    return {
      ok: video.paused,
      message: video.paused ? "" : "Pause button did not stop playback."
    };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    (async () => {
      if (message.type !== MESSAGE_TYPE) {
        sendResponse({ ok: false, message: "Ignored." });
        return;
      }

      await loadSettings();

      if (message.command === "play") {
        sendResponse(await attemptPlay());
        return;
      }

      if (message.command === "pause") {
        sendResponse(attemptPause());
        return;
      }

      sendResponse({ ok: false, message: "Unknown Instagram command." });
    })().catch((error) => {
      console.error("[TikTokWhileChatGPT/instagram] Command failed", error);
      sendResponse({ ok: false, message: error.message });
    });

    return true;
  });
})();
