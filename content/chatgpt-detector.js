(function () {
  if (window.ChatGptDetector) {
    return;
  }

  const core = window.TtwcDetectorCore;
  const ENTER_SUBMIT_COOLDOWN_MS = 600;
  const START_TIMEOUT_MS = 10000;
  const POLL_INTERVAL_MS = 1000;
  const RECENT_ACTIVITY_MS = 1500;

  const TEXTAREA_SELECTORS = [
    'textarea[data-testid="prompt-textarea"]',
    '#prompt-textarea',
    'textarea',
    'textarea[placeholder*="Message"]',
    'div[contenteditable="true"][data-testid="prompt-textarea"]',
    'div[contenteditable="true"][id="prompt-textarea"]',
    'div.ProseMirror[contenteditable="true"]',
    '[contenteditable="true"][role="textbox"]',
    'div[contenteditable="true"][translate="no"]'
  ];

  const STOP_BUTTON_SELECTORS = [
    'button[data-testid="stop-button"]',
    'button[data-testid*="stop"]',
    'button[aria-label*="Stop"]',
    'button[aria-label*="stop"]'
  ];

  const SEND_BUTTON_SELECTORS = [
    'button[data-testid="send-button"]',
    'button[data-testid*="send"]',
    'button[aria-label*="Send"]',
    'button[aria-label*="send"]'
  ];
  const VOICE_TERMS = ["voice", "microphone", "mic", "record", "recording", "listening", "dictate", "speech"];

  class ChatGptDetector {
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
      this.finishTimer = null;
      this.observer = null;
      this.pollInterval = null;
      this.lastRelevantMutationAt = 0;
      this.lastProgressEmitAt = 0;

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

    getComposerCandidates() {
      const seen = new Set();
      const candidates = [];

      for (const selector of TEXTAREA_SELECTORS) {
        const matches = document.querySelectorAll(selector);
        for (const match of matches) {
          if (seen.has(match)) {
            continue;
          }
          seen.add(match);
          candidates.push(match);
        }
      }

      return candidates;
    }

    scoreComposerCandidate(node) {
      if (!(node instanceof Element) || !node.isConnected) {
        return -Infinity;
      }

      let score = 0;
      if (core.isElementVisible(node)) {
        score += 1000;
      }

      const rect = node.getBoundingClientRect();
      if (rect.bottom > window.innerHeight * 0.45) {
        score += 300;
      }
      if (rect.top > window.innerHeight * 0.25) {
        score += 150;
      }

      const form = node.closest("form");
      if (form) {
        score += 200;
      }

      if (node.closest('[role="dialog"]')) {
        score -= 250;
      }

      if (core.getNodeText(node)) {
        score += 50;
      }

      const ariaLabel = (node.getAttribute("aria-label") || "").toLowerCase();
      const placeholder = (node.getAttribute("placeholder") || "").toLowerCase();
      const hintText = `${ariaLabel} ${placeholder}`;
      if (hintText.includes("message") || hintText.includes("chat") || hintText.includes("ask")) {
        score += 120;
      }

      if (this.findSendButtonNearNode(node)) {
        score += 250;
      }

      return score;
    }

    getComposerNode() {
      const candidates = this.getComposerCandidates();
      if (!candidates.length) {
        return null;
      }

      return candidates
        .map((node) => ({ node, score: this.scoreComposerCandidate(node) }))
        .sort((left, right) => right.score - left.score)[0]
        ?.node || null;
    }

    getStopButton() {
      return core.queryFirst(STOP_BUTTON_SELECTORS);
    }

    getSendButton() {
      const composer = this.getComposerNode();
      return this.findSendButtonNearNode(composer) || core.queryFirst(SEND_BUTTON_SELECTORS);
    }

    getVoiceControlState() {
      const controls = Array.from(document.querySelectorAll("button, [role='button']"));
      return controls.some((control) => {
        if (!(control instanceof Element) || !core.isElementVisible(control)) {
          return false;
        }

        const label = [
          control.getAttribute("aria-label"),
          control.getAttribute("title"),
          control.getAttribute("data-testid"),
          control.textContent
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();

        if (!label) {
          return false;
        }

        const mentionsVoice = VOICE_TERMS.some((term) => label.includes(term));
        const looksActive =
          label.includes("stop recording") ||
          label.includes("stop listening") ||
          label.includes("listening") ||
          label.includes("recording") ||
          label.includes("dictating");

        return mentionsVoice && looksActive;
      });
    }

    findSendButtonNearNode(node) {
      if (!(node instanceof Element)) {
        return null;
      }

      const form = node.closest("form");
      if (form) {
        const match = core.queryFirst(SEND_BUTTON_SELECTORS, form);
        if (match) {
          return match;
        }
      }

      const container = node.closest("main, form, section, div");
      if (!container) {
        return null;
      }

      const nodeRect = node.getBoundingClientRect();
      const scoredButtons = Array.from(container.querySelectorAll("button"))
        .map((button) => {
          const combinedLabel = [
            button.getAttribute("aria-label"),
            button.getAttribute("title"),
            button.getAttribute("data-testid"),
            button.textContent
          ]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();

          const looksLikeSend =
            combinedLabel.includes("send") ||
            combinedLabel.includes("submit") ||
            combinedLabel.includes("arrow up");

          if (!looksLikeSend && !SEND_BUTTON_SELECTORS.some((selector) => button.matches(selector))) {
            return null;
          }

          const rect = button.getBoundingClientRect();
          const distance = Math.abs(rect.top - nodeRect.bottom) + Math.abs(rect.right - nodeRect.right);
          return {
            button,
            score: (core.isElementVisible(button) ? 1000 : 0) - distance
          };
        })
        .filter(Boolean)
        .sort((left, right) => right.score - left.score);

      return scoredButtons[0]?.button || null;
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
        hasStopControl,
        idleComposerReady: Boolean(composerReady || sendButtonVisible),
        isGenerating: hasStopControl,
        isVoiceRecording: this.getVoiceControlState()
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
      const uiState = this.readUiState();
      const promptText = uiState.promptText;
      if (!promptText || uiState.isVoiceRecording) {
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
      const composerInForm = form ? this.getComposerCandidates().find((node) => form.contains(node)) : null;
      if (!form || (!composer && !composerInForm)) {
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
      const looksLikeVoiceButton = VOICE_TERMS.some((term) => combinedLabel.includes(term));

      const buttonForm = button.closest("form");
      const buttonNearComposer = this.getComposerCandidates().some((node) => {
        if (!(node instanceof Element)) {
          return false;
        }

        if (buttonForm && buttonForm.contains(node)) {
          return true;
        }

        const nodeRect = node.getBoundingClientRect();
        const buttonRect = button.getBoundingClientRect();
        return Math.abs(buttonRect.top - nodeRect.bottom) < 220 && Math.abs(buttonRect.right - nodeRect.right) < 220;
      });

      if (
        !looksLikeVoiceButton &&
        (
          (sendButton && (button === sendButton || sendButton.contains(button) || button.contains(sendButton))) ||
          (looksLikeSendButton && buttonNearComposer)
        )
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
      if (uiState.isVoiceRecording) {
        return;
      }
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

  window.ChatGptDetector = ChatGptDetector;
})();
