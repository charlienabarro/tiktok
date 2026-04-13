(function () {
  if (window.TtwcDetectorCore) {
    return;
  }

  const PROGRESS_EMIT_COOLDOWN_MS = 700;

  function queryFirst(selectors, root = document) {
    for (const selector of selectors) {
      const match = root.querySelector(selector);
      if (match) {
        return match;
      }
    }
    return null;
  }

  function getVisibleArea(element) {
    if (!(element instanceof Element)) {
      return 0;
    }

    const rect = element.getBoundingClientRect();
    const width = Math.max(0, Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0));
    const height = Math.max(0, Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0));
    return width * height;
  }

  function isElementVisible(element) {
    return element instanceof Element && element.offsetParent !== null && getVisibleArea(element) > 0;
  }

  function getNodeText(node) {
    if (!node) {
      return "";
    }

    if ("value" in node && typeof node.value === "string") {
      return node.value.trim();
    }

    return (node.textContent || "").trim();
  }

  function clampFinishSettleMs(value, fallback = 500) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) {
      return fallback;
    }

    return Math.max(300, Math.min(700, Math.round(numeric)));
  }

  function shouldEmitProgress(lastProgressEmitAt, now = Date.now()) {
    return now - lastProgressEmitAt >= PROGRESS_EMIT_COOLDOWN_MS;
  }

  window.TtwcDetectorCore = {
    queryFirst,
    getVisibleArea,
    isElementVisible,
    getNodeText,
    clampFinishSettleMs,
    shouldEmitProgress
  };
})();
