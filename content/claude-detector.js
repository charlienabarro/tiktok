(function () {
  if (window.ClaudeDetector) {
    return;
  }

  const core = window.TtwcDetectorCore;
  const ENTER_SUBMIT_COOLDOWN_MS = 600;
  const START_TIMEOUT_MS = 10000;
  const POLL_INTERVAL_MS = 1000;
  const RECENT_ACTIVITY_MS = 1500;

  const COMPOSER_SELECTORS = [
    'div[contenteditable="true"][data-is-composer="true"]',
    'div[contenteditable="true"][enterkeyhint="enter"]',
    'div[contenteditable="true"][role="textbox"]',
    'div.ProseMirror[contenteditable="true"]',
    'textarea[placeholder*="Message"]',
    'textarea',
    'div[contenteditable="true"]'
  ];

  const STOP_BUTTON_SELECTORS = [
    'button[aria-label*="Stop"]',
    'button[aria-label*="stop"]',
    'button[data-testid*="stop"]'
  ];

  const SEND_BUTTON_SELECTORS = [
    'button[aria-label*="Send"]',
    'button[aria-label*="send"]',
    'button[data-testid*="send"]',
    'button[type="submit"]'
  ];

  class ClaudeDetector {
    constructor(options) {
      this.onEvent = options.onEvent;
      this.getFinishSettleMs = options.getFinishSettleMs;
      this.isSiteEnabled = options.isSiteEnabled;
      this.log = options.log || (() => {});

      this.submissionId = 0;
      this.activeSubmissionId = null;
      this.awaitingStart = false;
      this.awaitingStartUntil = 0;
      this.isGenerating = false;
      this.lastSubmitFingerprint = "";
      this.lastSubmitAt = 0;
      this.lastRelevantMutationAt = 0;
      this.lastProgressEmitAt = 0;
      this.finishTimer = null;
      this.observer = null;
      this.pollInterval = null;

      this.boundEvaluate = this.evaluateState.bind(this);
      this.boundHandleSubmit = this.handleDomSubmit.bind(this);
      this.boundHandleClick = this.handleDomClick.bind(this);
      this.boundHandleKeydown = this.handleDomKeydown.bind(this);
    }

    start() {
      document.addEventListener("submit", this.boundHandleSubmit, true);
      document.addEventListener("click", this.boundHandleClick, true);
      document.addEventListener("keydown", this.boundHandleKeydown, true);
      document.addEventListener("visibilitychange", this.boundEvaluate, true);

      this.observer = new MutationObserver((mutations) => {
        if (this.hasRelevantMutation(mutations)) {
          this.lastRelevantMutationAt = Date.now();
          this.emitProgress("mutation");
        }
        this.evaluateState();
      });

      this.observer.observe(document.documentElement || document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true
      });

      this.pollInterval = window.setInterval(() => {
        if (this.awaitingStart || this.isGenerating) {
          this.evaluateState();
        }
      }, POLL_INTERVAL_MS);

      this.evaluateState();
    }

    stop() {
      document.removeEventListener("submit", this.boundHandleSubmit, true);
      document.removeEventListener("click", this.boundHandleClick, true);
      document.removeEventListener("keydown", this.boundHandleKeydown, true);
      document.removeEventListener("visibilitychange", this.boundEvaluate, true);

      if (this.observer) {
        this.observer.disconnect();
      }

      if (this.finishTimer) {
        clearTimeout(this.finishTimer);
        this.finishTimer = null;
      }

      if (this.pollInterval) {
        clearInterval(this.pollInterval);
        this.pollInterval = null;
      }
    }

    getComposerNode() {
      return core.queryFirst(COMPOSER_SELECTORS);
    }

    getStopButton() {
      return core.queryFirst(STOP_BUTTON_SELECTORS);
    }

    getSendButton() {
      return core.queryFirst(SEND_BUTTON_SELECTORS);
    }

    isNodeInsideComposer(node) {
      if (!(node instanceof Node)) {
        return false;
      }

      const composer = this.getComposerNode();
      if (!composer) {
        return false;
      }

      return composer === node || composer.contains(node);
    }

    hasRelevantMutation(mutations) {
      return mutations.some((mutation) => {
        if (this.isNodeInsideComposer(mutation.target)) {
          return false;
        }

        if (mutation.type === "childList") {
          return Array.from(mutation.addedNodes).some((node) => {
            if (this.isNodeInsideComposer(node)) {
              return false;
            }

            if (node.nodeType === Node.TEXT_NODE) {
              return Boolean((node.textContent || "").trim());
            }

            return true;
          });
        }

        if (mutation.type === "characterData") {
          return Boolean((mutation.target.textContent || "").trim());
        }

        if (mutation.type === "attributes") {
          return true;
        }

        return false;
      });
    }

    readUiState() {
      const composer = this.getComposerNode();
      const promptText = core.getNodeText(composer);
      const stopButton = this.getStopButton();
      const sendButton = this.getSendButton();
      const stopText = stopButton ? core.getNodeText(stopButton).toLowerCase() : "";
      const hasStopControl = Boolean(
        stopButton &&
          stopButton.offsetParent !== null &&
          (!stopButton.disabled || stopText.includes("stop"))
      );
      const sendButtonVisible = Boolean(sendButton && sendButton.offsetParent !== null);
      const composerReady = Boolean(
        composer &&
          composer.isConnected &&
          composer.getAttribute("contenteditable") !== "false" &&
          !composer.disabled &&
          !composer.readOnly
      );

      return {
        promptText,
        isGenerating: hasStopControl,
        idleComposerReady: Boolean(composerReady || sendButtonVisible)
      };
    }

    emit(event) {
      if (!this.isSiteEnabled()) {
        return;
      }

      this.log("Emitting", event);
      this.onEvent(event);
    }

    emitProgress(source) {
      if (!this.isGenerating || !this.activeSubmissionId) {
        return;
      }

      const now = Date.now();
      if (!core.shouldEmitProgress(this.lastProgressEmitAt, now)) {
        return;
      }

      this.lastProgressEmitAt = now;
      this.emit({
        event: "generation-progress",
        submissionId: this.activeSubmissionId,
        source
      });
    }

    registerPromptSubmitted(source) {
      const promptText = this.readUiState().promptText;
      if (!promptText) {
        return;
      }

      const now = Date.now();
      if (
        promptText === this.lastSubmitFingerprint &&
        now - this.lastSubmitAt < ENTER_SUBMIT_COOLDOWN_MS
      ) {
        return;
      }

      this.submissionId += 1;
      this.activeSubmissionId = this.submissionId;
      this.awaitingStart = true;
      this.awaitingStartUntil = now + START_TIMEOUT_MS;
      this.lastSubmitFingerprint = promptText;
      this.lastSubmitAt = now;
      this.lastRelevantMutationAt = now;
      this.lastProgressEmitAt = 0;

      if (this.finishTimer) {
        clearTimeout(this.finishTimer);
        this.finishTimer = null;
      }

      this.emit({
        event: "prompt-submitted",
        source,
        submissionId: this.submissionId
      });

      if (!this.isGenerating) {
        this.isGenerating = true;
        this.emit({
          event: "generation-started",
          submissionId: this.activeSubmissionId,
          source: "prompt-submit"
        });
      }

      this.emitProgress("prompt-submit");
      this.evaluateState();
    }

    handleDomSubmit(event) {
      const form = event.target instanceof HTMLFormElement ? event.target : event.target?.closest?.("form");
      const composer = this.getComposerNode();
      if (!form || !composer || !form.contains(composer)) {
        return;
      }

      this.registerPromptSubmitted("form-submit");
    }

    handleDomClick(event) {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) {
        return;
      }

      const button = target.closest("button");
      if (!button) {
        return;
      }

      const sendButton = this.getSendButton();
      const combinedLabel = [
        button.getAttribute("aria-label"),
        button.getAttribute("title"),
        button.getAttribute("data-testid"),
        button.textContent
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

      const looksLikeSendButton =
        combinedLabel.includes("send") ||
        combinedLabel.includes("submit") ||
        combinedLabel.includes("arrow up");

      if (
        (sendButton && (button === sendButton || sendButton.contains(button) || button.contains(sendButton))) ||
        looksLikeSendButton
      ) {
        this.registerPromptSubmitted("send-click");
      }
    }

    handleDomKeydown(event) {
      if (event.key !== "Enter" || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }

      const composer = this.getComposerNode();
      const target = event.target instanceof Element ? event.target : null;
      if (!composer || !target || (target !== composer && !composer.contains(target))) {
        return;
      }

      this.registerPromptSubmitted("enter-key");
    }

    evaluateState() {
      const now = Date.now();
      const uiState = this.readUiState();
      const hasRecentActivity = now - this.lastRelevantMutationAt < RECENT_ACTIVITY_MS;

      if (this.awaitingStart && now > this.awaitingStartUntil) {
        this.awaitingStart = false;
      }

      if (!this.isGenerating && this.awaitingStart && uiState.isGenerating) {
        this.awaitingStart = false;
        this.isGenerating = true;
        this.emit({
          event: "generation-started",
          submissionId: this.activeSubmissionId,
          source: "ui-stop-control"
        });
        this.emitProgress("ui-stop-control");
        return;
      }

      if (this.isGenerating && uiState.isGenerating) {
        this.lastRelevantMutationAt = now;
        this.emitProgress("ui-generating");
      }

      if (this.isGenerating && hasRecentActivity && this.finishTimer) {
        clearTimeout(this.finishTimer);
        this.finishTimer = null;
      }

      if (this.isGenerating && !uiState.isGenerating && !hasRecentActivity && uiState.idleComposerReady) {
        if (this.finishTimer) {
          return;
        }

        const settleDelay = core.clampFinishSettleMs(this.getFinishSettleMs(), 500);
        this.finishTimer = setTimeout(() => {
          this.finishTimer = null;
          const settledState = this.readUiState();
          const settledHasRecentActivity = Date.now() - this.lastRelevantMutationAt < RECENT_ACTIVITY_MS;
          if (
            this.isGenerating &&
            !settledState.isGenerating &&
            !settledHasRecentActivity &&
            settledState.idleComposerReady
          ) {
            this.isGenerating = false;
            this.awaitingStart = false;
            this.emit({
              event: "generation-finished",
              submissionId: this.activeSubmissionId
            });
          }
        }, settleDelay);
      }
    }
  }

  window.ClaudeDetector = ClaudeDetector;
})();
