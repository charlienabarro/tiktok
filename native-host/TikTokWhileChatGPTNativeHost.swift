import AppKit
import ApplicationServices
import Foundation

let helperVersion = "0.2.1"
let pollIntervalSeconds = 0.35
let recentActivitySeconds = 1.5
let finishSettleSeconds = 0.5
let progressEmitCooldownSeconds = 0.7
let chromeBundleIdentifiers = [
  "com.google.Chrome",
  "com.google.Chrome.canary",
  "org.chromium.Chromium"
]

struct NativeAppConfig {
  let appId: String
  let displayName: String
  let bundleIdentifiers: [String]
  let fallbackNames: [String]
}

let monitoredAppConfigs = [
  NativeAppConfig(
    appId: "chatgpt-desktop",
    displayName: "ChatGPT.app",
    bundleIdentifiers: ["com.openai.chat"],
    fallbackNames: ["ChatGPT"]
  ),
  NativeAppConfig(
    appId: "codex-desktop",
    displayName: "Codex.app",
    bundleIdentifiers: ["com.openai.codex"],
    fallbackNames: ["Codex"]
  )
]

struct WindowRef: Equatable {
  let title: String
  let index: Int

  var dictionary: [String: Any] {
    [
      "title": title,
      "index": index
    ]
  }
}

struct Snapshot {
  let appId: String
  let displayName: String
  let appRunning: Bool
  let accessibilityTrusted: Bool
  let frontmost: Bool
  let windowRef: WindowRef?
  let composerText: String
  let composerReady: Bool
  let stopVisible: Bool
  let sendVisible: Bool
  let sendEnabled: Bool
  let voiceRecordingVisible: Bool
  let treeFingerprint: String
}

struct ButtonMatch {
  let element: AXUIElement
  let label: String
  let enabled: Bool
}

enum PromptLifecycleState: String {
  case idle = "idle"
  case voiceRecording = "voice_recording"
  case armedWithText = "armed_with_text"
  case submittedWaitingForRun = "submitted_waiting_for_run"
  case generating = "generating"
}

final class NativeMessagingHost {
  private let inputHandle = FileHandle.standardInput
  private let outputHandle = FileHandle.standardOutput
  private var inputBuffer = Data()
  private var inputSource: DispatchSourceRead?
  private var pollTimer: DispatchSourceTimer?
  private let monitors = monitoredAppConfigs.map(DesktopAppMonitor.init)

  func run() {
    sendMessage(type: "hello", payload: [
      "helperVersion": helperVersion,
      "platform": "macOS"
    ])
    for monitor in monitors {
      sendStatus(monitor.captureSnapshot())
    }

    inputSource = DispatchSource.makeReadSource(fileDescriptor: STDIN_FILENO, queue: .global(qos: .userInitiated))
    inputSource?.setEventHandler { [weak self] in
      self?.readAvailableInput()
    }
    inputSource?.setCancelHandler {
      try? self.inputHandle.close()
    }
    inputSource?.resume()

    pollTimer = DispatchSource.makeTimerSource(queue: .main)
    pollTimer?.schedule(deadline: .now() + .milliseconds(200), repeating: .milliseconds(Int(pollIntervalSeconds * 1000)))
    pollTimer?.setEventHandler { [weak self] in
      self?.poll()
    }
    pollTimer?.resume()

    dispatchMain()
  }

  private func readAvailableInput() {
    let data = inputHandle.availableData
    if data.isEmpty {
      exit(0)
    }

    inputBuffer.append(data)
    processBufferedMessages()
  }

  private func processBufferedMessages() {
    while inputBuffer.count >= 4 {
      let lengthData = inputBuffer.prefix(4)
      let messageLength = lengthData.withUnsafeBytes { rawBuffer in
        rawBuffer.load(as: UInt32.self).littleEndian
      }

      let totalLength = 4 + Int(messageLength)
      if inputBuffer.count < totalLength {
        return
      }

      let messageData = inputBuffer.subdata(in: 4..<totalLength)
      inputBuffer.removeSubrange(0..<totalLength)

      guard
        let object = try? JSONSerialization.jsonObject(with: messageData) as? [String: Any],
        let type = object["type"] as? String,
        type == "command",
        let command = object["command"] as? String
      else {
        sendMessage(type: "error", payload: [
          "message": "Received an invalid native messaging payload."
        ])
        continue
      }

      let payload = object["payload"] as? [String: Any] ?? [:]
      handleCommand(command, payload: payload)
    }
  }

  private func handleCommand(_ command: String, payload: [String: Any]) {
    switch command {
    case "ping":
      sendMessage(type: "command-response", command: command, payload: [
        "ok": true,
        "message": "pong",
        "helperVersion": helperVersion
      ])
      for monitor in monitors {
        sendStatus(monitor.captureSnapshot())
      }
    case "get-app-status":
      for monitor in monitors {
        sendStatus(monitor.captureSnapshot())
      }
      sendMessage(type: "command-response", command: command, payload: [
        "ok": true
      ])
    case "focus-native-app-window":
      let helperAppId = payload["app"] as? String ?? payload["appId"] as? String ?? ""
      let windowRef = WindowRef(dictionary: payload["windowRef"] as? [String: Any])
      let result = monitor(for: helperAppId)?.focusNativeApp(windowRef: windowRef) ?? [
        "ok": false,
        "message": "Unknown desktop app."
      ]
      sendMessage(type: "command-response", command: command, payload: result)
    case "activate-chrome":
      sendMessage(type: "command-response", command: command, payload: activateChrome())
    default:
      sendMessage(type: "command-response", command: command, payload: [
        "ok": false,
        "message": "Unknown command."
      ])
    }
  }

  private func poll() {
    for monitor in monitors {
      let snapshot = monitor.captureSnapshot()
      if monitor.shouldEmitStatus(for: snapshot) {
        sendStatus(snapshot)
      }

      for event in monitor.process(snapshot: snapshot) {
        sendMessage(type: "app-event", payload: event)
      }
    }
  }

  private func monitor(for helperAppId: String) -> DesktopAppMonitor? {
    monitors.first(where: { $0.config.appId == helperAppId })
  }

  private func sendStatus(_ snapshot: Snapshot) {
    var payload: [String: Any] = [
      "helperVersion": helperVersion,
      "app": snapshot.appId,
      "displayName": snapshot.displayName,
      "appRunning": snapshot.appRunning,
      "accessibilityTrusted": snapshot.accessibilityTrusted,
      "frontmost": snapshot.frontmost
    ]
    if let windowRef = snapshot.windowRef {
      payload["windowRef"] = windowRef.dictionary
    }
    sendMessage(type: "app-status", payload: payload)
  }

  private func sendMessage(type: String, command: String? = nil, payload: [String: Any]) {
    var message: [String: Any] = [
      "type": type
    ]
    if let command {
      message["command"] = command
    }
    message["payload"] = payload

    guard let encoded = try? JSONSerialization.data(withJSONObject: message) else {
      return
    }

    var length = UInt32(encoded.count).littleEndian
    let prefix = Data(bytes: &length, count: 4)
    do {
      try outputHandle.write(contentsOf: prefix + encoded)
    } catch {
      exit(0)
    }
  }

  private func activateChrome() -> [String: Any] {
    guard let chrome = chromeBundleIdentifiers
      .lazy
      .compactMap({ NSRunningApplication.runningApplications(withBundleIdentifier: $0).first })
      .first
    else {
      return [
        "ok": false,
        "message": "Google Chrome is not running."
      ]
    }

    chrome.unhide()
    let activated = activateApplication(bundleIdentifier: chrome.bundleIdentifier ?? "")
    if !activated {
      return [
        "ok": false,
        "message": "macOS refused to activate Google Chrome."
      ]
    }

    return [
      "ok": true,
      "bundleIdentifier": chrome.bundleIdentifier ?? ""
    ]
  }

  private func activateApplication(bundleIdentifier: String) -> Bool {
    guard !bundleIdentifier.isEmpty else {
      return false
    }

    let escapedBundleIdentifier = bundleIdentifier.replacingOccurrences(of: "\"", with: "\\\"")
    let source = "tell application id \"\(escapedBundleIdentifier)\" to activate"
    var errorInfo: NSDictionary?
    let script = NSAppleScript(source: source)
    script?.executeAndReturnError(&errorInfo)
    return errorInfo == nil
  }
}

final class DesktopAppMonitor {
  let config: NativeAppConfig

  private var lastSnapshot: Snapshot?
  private var lastStatusFingerprint = ""
  private var lastRelevantChangeAt = Date.distantPast
  private var lastFrontmostAt = Date.distantPast
  private var finishCandidateAt: Date?
  private var lastProgressEventAt = Date.distantPast
  private var submissionId = 0
  private var activeSubmissionId: Int?
  private var lifecycleState: PromptLifecycleState = .idle
  private var sentPermissionMissing = false
  private var sentAppUnavailable = false
  private var lastArmedAt = Date.distantPast
  private var lastSubmittedAt = Date.distantPast

  init(config: NativeAppConfig) {
    self.config = config
  }

  func captureSnapshot() -> Snapshot {
    guard let app = runningApplication() else {
      return Snapshot(
        appId: config.appId,
        displayName: config.displayName,
        appRunning: false,
        accessibilityTrusted: AXIsProcessTrusted(),
        frontmost: false,
        windowRef: nil,
        composerText: "",
        composerReady: false,
        stopVisible: false,
        sendVisible: false,
        sendEnabled: false,
        voiceRecordingVisible: false,
        treeFingerprint: ""
      )
    }

    let accessibilityTrusted = AXIsProcessTrusted()
    guard accessibilityTrusted else {
      return Snapshot(
        appId: config.appId,
        displayName: config.displayName,
        appRunning: true,
        accessibilityTrusted: false,
        frontmost: app.isActive,
        windowRef: nil,
        composerText: "",
        composerReady: false,
        stopVisible: false,
        sendVisible: false,
        sendEnabled: false,
        voiceRecordingVisible: false,
        treeFingerprint: ""
      )
    }

    let appElement = AXUIElementCreateApplication(app.processIdentifier)
    let focusedWindow = elementAttribute(appElement, "AXFocusedWindow")
    let windows = elementArrayAttribute(appElement, "AXWindows")
    let window = focusedWindow ?? windows.first
    let windowRef = window.flatMap { buildWindowRef(for: $0, among: windows) }

    let nodes = window.map { collectDescendants(from: $0, maxDepth: 8, nodeLimit: 700) } ?? []
    let composerCandidate = bestComposerCandidate(from: nodes, window: window)
    let stopMatch = findButtonMatch(in: nodes, matching: ["stop", "cancel", "interrupt", "abort", "terminate"])
    let sendMatch = findButtonMatch(in: nodes, matching: ["send", "submit", "arrow up", "run", "start", "execute"])
    let stopVisible = stopMatch != nil
    let sendVisible = sendMatch != nil
    let sendEnabled = sendMatch?.enabled ?? false
    let voiceRecordingVisible = findVoiceRecordingIndicator(in: nodes)
    let composerText = (composerCandidate.map { readStringValue(from: $0) } ?? "")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let composerReady = composerCandidate != nil || sendVisible
    let fingerprint = buildFingerprint(from: nodes, excluding: composerCandidate)

    return Snapshot(
      appId: config.appId,
      displayName: config.displayName,
      appRunning: true,
      accessibilityTrusted: true,
      frontmost: app.isActive,
      windowRef: windowRef,
      composerText: composerText,
      composerReady: composerReady || sendVisible,
      stopVisible: stopVisible,
      sendVisible: sendVisible,
      sendEnabled: sendEnabled,
      voiceRecordingVisible: voiceRecordingVisible,
      treeFingerprint: fingerprint
    )
  }

  func shouldEmitStatus(for snapshot: Snapshot) -> Bool {
    let fingerprint = [
      snapshot.appRunning ? "1" : "0",
      snapshot.accessibilityTrusted ? "1" : "0",
      snapshot.frontmost ? "1" : "0",
      snapshot.windowRef?.title ?? "",
      String(snapshot.windowRef?.index ?? -1)
    ].joined(separator: "|")

    if fingerprint != lastStatusFingerprint {
      lastStatusFingerprint = fingerprint
      return true
    }

    return false
  }

  func process(snapshot: Snapshot) -> [[String: Any]] {
    var events: [[String: Any]] = []
    let now = Date()

    if snapshot.frontmost {
      lastFrontmostAt = now
    }

    if !snapshot.accessibilityTrusted {
      if !sentPermissionMissing {
        events.append(eventPayload(event: "permission-missing", snapshot: snapshot))
        sentPermissionMissing = true
      }
      sentAppUnavailable = false
      resetPromptTracking()
      lastSnapshot = snapshot
      return events
    }
    sentPermissionMissing = false

    if !snapshot.appRunning {
      if !sentAppUnavailable {
        events.append(eventPayload(event: "app-unavailable", snapshot: snapshot))
        sentAppUnavailable = true
      }
      resetPromptTracking()
      lastSnapshot = snapshot
      return events
    }
    sentAppUnavailable = false

    let previous = lastSnapshot

    if let previous, previous.treeFingerprint != snapshot.treeFingerprint, !snapshot.treeFingerprint.isEmpty {
      lastRelevantChangeAt = now
      if lifecycleState == .generating && shouldEmitProgress(at: now) {
        lastProgressEventAt = now
        events.append(eventPayload(event: "generation-progress", snapshot: snapshot))
      }
    }

    if lifecycleState != .generating && snapshot.voiceRecordingVisible {
      transition(to: .voiceRecording, reason: "voice-recording-visible", snapshot: snapshot)
      lastSnapshot = snapshot
      return events
    }

    if lifecycleState == .voiceRecording && !snapshot.voiceRecordingVisible {
      if hasComposerText(snapshot) && snapshot.composerReady {
        lastArmedAt = now
        transition(to: .armedWithText, reason: "voice-ended-with-text", snapshot: snapshot)
      } else {
        transition(to: .idle, reason: "voice-ended", snapshot: snapshot)
      }
    }

    if lifecycleState != .generating && !snapshot.voiceRecordingVisible {
      if hasComposerText(snapshot) && snapshot.composerReady {
        if lifecycleState != .submittedWaitingForRun {
          lastArmedAt = now
          transition(to: .armedWithText, reason: "composer-armed", snapshot: snapshot)
        }
      } else if lifecycleState == .armedWithText && !snapshot.stopVisible && snapshot.sendVisible {
        transition(to: .idle, reason: "composer-cleared-without-submit", snapshot: snapshot)
      }
    }

    if config.appId == "codex-desktop",
       (lifecycleState == .idle || lifecycleState == .voiceRecording),
       !snapshot.voiceRecordingVisible,
       let generationStartReason = detectCodexFallbackStartReason(previous: previous, current: snapshot, now: now) {
      submissionId += 1
      activeSubmissionId = submissionId
      lastSubmittedAt = now
      lastRelevantChangeAt = now
      finishCandidateAt = nil
      transition(to: .generating, reason: "fallback-\(generationStartReason)", snapshot: snapshot)
      lastProgressEventAt = now
      debugLog("prompt-submitted", fields: [
        "reason": "fallback-\(generationStartReason)",
        "composerHasText": hasComposerText(snapshot),
        "sendVisible": snapshot.sendVisible,
        "sendEnabled": snapshot.sendEnabled,
        "stopVisible": snapshot.stopVisible
      ])
      events.append(eventPayload(event: "prompt-submitted", snapshot: snapshot))
      debugLog("generation-started", fields: [
        "reason": "fallback-\(generationStartReason)",
        "composerHasText": hasComposerText(snapshot),
        "sendVisible": snapshot.sendVisible,
        "sendEnabled": snapshot.sendEnabled,
        "stopVisible": snapshot.stopVisible
      ])
      events.append(eventPayload(event: "generation-started", snapshot: snapshot))
      events.append(eventPayload(event: "generation-progress", snapshot: snapshot))
      lastSnapshot = snapshot
      return events
    }

    if lifecycleState == .armedWithText {
      if let submitReason = detectSubmissionReason(previous: previous, current: snapshot, now: now) {
        submissionId += 1
        activeSubmissionId = submissionId
        lastSubmittedAt = now
        lastRelevantChangeAt = now
        finishCandidateAt = nil
        transition(to: .submittedWaitingForRun, reason: submitReason, snapshot: snapshot)
        debugLog("prompt-submitted", fields: [
          "reason": submitReason,
          "composerHasText": hasComposerText(snapshot),
          "sendVisible": snapshot.sendVisible,
          "sendEnabled": snapshot.sendEnabled,
          "stopVisible": snapshot.stopVisible
        ])
        events.append(eventPayload(event: "prompt-submitted", snapshot: snapshot))
      } else if let generationStartReason = detectGenerationStartReason(previous: previous, current: snapshot, now: now) {
        submissionId += 1
        activeSubmissionId = submissionId
        lastSubmittedAt = now
        lastRelevantChangeAt = now
        finishCandidateAt = nil
        transition(to: .generating, reason: "direct-\(generationStartReason)", snapshot: snapshot)
        lastProgressEventAt = now
        debugLog("prompt-submitted", fields: [
          "reason": "direct-\(generationStartReason)",
          "composerHasText": hasComposerText(snapshot),
          "sendVisible": snapshot.sendVisible,
          "sendEnabled": snapshot.sendEnabled,
          "stopVisible": snapshot.stopVisible
        ])
        events.append(eventPayload(event: "prompt-submitted", snapshot: snapshot))
        debugLog("generation-started", fields: [
          "reason": "direct-\(generationStartReason)",
          "composerHasText": hasComposerText(snapshot),
          "sendVisible": snapshot.sendVisible,
          "sendEnabled": snapshot.sendEnabled,
          "stopVisible": snapshot.stopVisible
        ])
        events.append(eventPayload(event: "generation-started", snapshot: snapshot))
        events.append(eventPayload(event: "generation-progress", snapshot: snapshot))
      }
    }

    if lifecycleState == .submittedWaitingForRun {
      if let generationStartReason = detectGenerationStartReason(previous: previous, current: snapshot, now: now) {
        transition(to: .generating, reason: generationStartReason, snapshot: snapshot)
        lastRelevantChangeAt = now
        finishCandidateAt = nil
        lastProgressEventAt = now
        debugLog("generation-started", fields: [
          "reason": generationStartReason,
          "composerHasText": hasComposerText(snapshot),
          "sendVisible": snapshot.sendVisible,
          "sendEnabled": snapshot.sendEnabled,
          "stopVisible": snapshot.stopVisible
        ])
        events.append(eventPayload(event: "generation-started", snapshot: snapshot))
        events.append(eventPayload(event: "generation-progress", snapshot: snapshot))
      } else if shouldResetSubmittedState(snapshot: snapshot, now: now) {
        if hasComposerText(snapshot) && snapshot.composerReady {
          lastArmedAt = now
          transition(to: .armedWithText, reason: "submit-not-confirmed", snapshot: snapshot)
        } else {
          transition(to: .idle, reason: "submit-reset", snapshot: snapshot)
        }
      }
    }

    if lifecycleState == .generating {
      if snapshot.stopVisible {
        lastRelevantChangeAt = now
        if shouldEmitProgress(at: now) {
          lastProgressEventAt = now
          events.append(eventPayload(event: "generation-progress", snapshot: snapshot))
        }
      }

      let recentActivity = now.timeIntervalSince(lastRelevantChangeAt) < recentActivitySeconds

      if !snapshot.stopVisible && !recentActivity && snapshot.composerReady && !snapshot.voiceRecordingVisible {
        if finishCandidateAt == nil {
          finishCandidateAt = now
        }
      } else {
        finishCandidateAt = nil
      }

      if let finishCandidateAt, now.timeIntervalSince(finishCandidateAt) >= finishSettleSeconds {
        self.finishCandidateAt = nil
        transition(to: .idle, reason: "generation-finished", snapshot: snapshot)
        debugLog("generation-finished", fields: [
          "composerHasText": hasComposerText(snapshot),
          "sendVisible": snapshot.sendVisible,
          "stopVisible": snapshot.stopVisible
        ])
        events.append(eventPayload(event: "generation-finished", snapshot: snapshot))
      }
    }

    lastSnapshot = snapshot
    return events
  }

  func focusNativeApp(windowRef: WindowRef?) -> [String: Any] {
    guard let app = runningApplication() else {
      return [
        "ok": false,
        "message": "\(config.displayName) is not running."
      ]
    }

    app.activate()
    guard AXIsProcessTrusted() else {
      return [
        "ok": false,
        "message": "Accessibility permission is required to focus \(config.displayName)."
      ]
    }

    let appElement = AXUIElementCreateApplication(app.processIdentifier)
    let windows = elementArrayAttribute(appElement, "AXWindows")
    let targetWindow = chooseWindow(from: windows, using: windowRef) ?? windows.first

    if let targetWindow {
      AXUIElementPerformAction(targetWindow, "AXRaise" as CFString)
      AXUIElementSetAttributeValue(appElement, "AXFocusedWindow" as CFString, targetWindow)
    }

    return [
      "ok": true
    ]
  }

  private func runningApplication() -> NSRunningApplication? {
    for bundleIdentifier in config.bundleIdentifiers {
      if let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundleIdentifier).first {
        return app
      }
    }

    let loweredFallbackNames = Set(config.fallbackNames.map { $0.lowercased() })
    return NSWorkspace.shared.runningApplications.first(where: { app in
      guard let localizedName = app.localizedName?.lowercased() else {
        return false
      }

      return loweredFallbackNames.contains(localizedName)
    })
  }

  private func eventPayload(event: String, snapshot: Snapshot) -> [String: Any] {
    var payload: [String: Any] = [
      "event": event,
      "app": config.appId,
      "submissionId": activeSubmissionId ?? submissionId,
      "timestamp": Date().timeIntervalSince1970
    ]
    if let windowRef = snapshot.windowRef {
      payload["windowRef"] = windowRef.dictionary
    }
    return payload
  }

  private func resetPromptTracking() {
    lifecycleState = .idle
    activeSubmissionId = nil
    finishCandidateAt = nil
    lastProgressEventAt = Date.distantPast
    lastArmedAt = Date.distantPast
    lastSubmittedAt = Date.distantPast
  }

  private func hasComposerText(_ snapshot: Snapshot) -> Bool {
    !snapshot.composerText.isEmpty
  }

  private func shouldEmitProgress(at now: Date) -> Bool {
    now.timeIntervalSince(lastProgressEventAt) >= progressEmitCooldownSeconds
  }

  private func transition(to newState: PromptLifecycleState, reason: String, snapshot: Snapshot) {
    if lifecycleState == newState {
      return
    }

    debugLog("state-transition", fields: [
      "from": lifecycleState.rawValue,
      "to": newState.rawValue,
      "reason": reason,
      "voiceRecordingVisible": snapshot.voiceRecordingVisible,
      "composerHasText": hasComposerText(snapshot),
      "sendVisible": snapshot.sendVisible,
      "sendEnabled": snapshot.sendEnabled,
      "stopVisible": snapshot.stopVisible
    ])
    lifecycleState = newState
  }

  private func detectSubmissionReason(previous: Snapshot?, current: Snapshot, now: Date) -> String? {
    let recentlyArmed = now.timeIntervalSince(lastArmedAt) < 12
    guard recentlyArmed else {
      return nil
    }

    let previousHadText = !((previous?.composerText ?? "").isEmpty)
    let sendDisabled = (previous?.sendEnabled ?? false) == true && current.sendEnabled == false
    let sendDisappeared = (previous?.sendVisible ?? false) == true && current.sendVisible == false
    let stopAppeared = (previous?.stopVisible ?? false) == false && current.stopVisible
    let textClearedAfterSendReady = previousHadText && current.composerText.isEmpty && ((previous?.sendVisible ?? false) || (previous?.sendEnabled ?? false))

    if stopAppeared {
      return "stop-appeared-after-armed"
    }

    if sendDisabled {
      return "send-disabled-after-armed"
    }

    if sendDisappeared {
      return "send-disappeared-after-armed"
    }

    if textClearedAfterSendReady {
      return "text-cleared-after-send-ready"
    }

    return nil
  }

  private func detectGenerationStartReason(previous: Snapshot?, current: Snapshot, now: Date) -> String? {
    if current.stopVisible {
      return "run-control-visible"
    }

    let recentActivity = now.timeIntervalSince(lastRelevantChangeAt) < recentActivitySeconds
    let fingerprintChanged = previous?.treeFingerprint != current.treeFingerprint
    let recentFrontmost = now.timeIntervalSince(lastFrontmostAt) < 6
    let recentlyArmed = now.timeIntervalSince(lastArmedAt) < 12

    if fingerprintChanged && recentActivity && (!current.sendVisible || !current.sendEnabled) {
      return "recent-activity-after-submit"
    }

    if config.appId == "codex-desktop" && fingerprintChanged && recentActivity && recentFrontmost && recentlyArmed {
      return "codex-activity-after-armed"
    }

    return nil
  }

  private func detectCodexFallbackStartReason(previous: Snapshot?, current: Snapshot, now: Date) -> String? {
    guard config.appId == "codex-desktop" else {
      return nil
    }

    let fingerprintChanged = previous?.treeFingerprint != current.treeFingerprint
    let recentActivity = now.timeIntervalSince(lastRelevantChangeAt) < recentActivitySeconds
    let recentFrontmost = now.timeIntervalSince(lastFrontmostAt) < 8
    let sendDisappeared = (previous?.sendVisible ?? false) == true && current.sendVisible == false
    let sendDisabled = (previous?.sendEnabled ?? false) == true && current.sendEnabled == false
    let stopAppeared = (previous?.stopVisible ?? false) == false && current.stopVisible

    if stopAppeared {
      return "codex-stop-appeared"
    }

    if sendDisabled && recentFrontmost {
      return "codex-send-disabled"
    }

    if sendDisappeared && recentFrontmost {
      return "codex-send-disappeared"
    }

    if fingerprintChanged && recentActivity && recentFrontmost && (!current.sendVisible || !current.sendEnabled || current.stopVisible) {
      return "codex-frontmost-activity"
    }

    return nil
  }

  private func shouldResetSubmittedState(snapshot: Snapshot, now: Date) -> Bool {
    now.timeIntervalSince(lastSubmittedAt) > 8 && !snapshot.stopVisible
  }

  private func debugLog(_ message: String, fields: [String: Any] = [:]) {
    var line = "[TTWC/helper/\(config.appId)] \(message)"
    if !fields.isEmpty,
       let data = try? JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys]),
       let text = String(data: data, encoding: .utf8) {
      line += " \(text)"
    }
    line += "\n"
    if let encoded = line.data(using: .utf8) {
      FileHandle.standardError.write(encoded)
    }
  }

  private func buildWindowRef(for window: AXUIElement, among windows: [AXUIElement]) -> WindowRef {
    let title = readStringValue(from: window)
    let index = windows.firstIndex(where: { CFEqual($0, window) }) ?? 0
    return WindowRef(title: title, index: index)
  }

  private func chooseWindow(from windows: [AXUIElement], using windowRef: WindowRef?) -> AXUIElement? {
    guard let windowRef else {
      return nil
    }

    if let byTitle = windows.first(where: { readStringValue(from: $0) == windowRef.title }) {
      return byTitle
    }

    if windows.indices.contains(windowRef.index) {
      return windows[windowRef.index]
    }

    return nil
  }

  private func collectDescendants(from root: AXUIElement, maxDepth: Int, nodeLimit: Int) -> [AXUIElement] {
    var result: [AXUIElement] = []
    var seen = Set<CFHashCode>()

    func visit(_ node: AXUIElement, depth: Int) {
      if result.count >= nodeLimit || depth > maxDepth {
        return
      }

      let hash = CFHash(node)
      if seen.contains(hash) {
        return
      }
      seen.insert(hash)
      result.append(node)

      let children = elementArrayAttribute(node, "AXChildren")
      guard !children.isEmpty else {
        return
      }

      for child in children {
        visit(child, depth: depth + 1)
      }
    }

    visit(root, depth: 0)
    return result
  }

  private func bestComposerCandidate(from nodes: [AXUIElement], window: AXUIElement?) -> AXUIElement? {
    let windowFrame = window.flatMap(frame(of:))
    let editableCandidates = nodes.filter { isEditableElement($0) }
    let candidates = editableCandidates.isEmpty
      ? nodes.filter { isPotentialComposerSurface($0) }
      : editableCandidates

    return candidates
      .map { node in
        (node, scoreComposer(node, windowFrame: windowFrame))
      }
      .sorted { left, right in
        left.1 > right.1
      }
      .first?.0
  }

  private func scoreComposer(_ node: AXUIElement, windowFrame: CGRect?) -> Double {
    var score = 0.0
    if let frame = frame(of: node) {
      score += max(frame.width * frame.height, 1.0) / 1000.0
      if let windowFrame, frame.maxY > windowFrame.height * 0.55 {
        score += 500
      }
      if frame.width > 280 {
        score += 200
      }
    }

    if (attribute(node, "AXFocused") as? Bool) == true {
      score += 1000
    }

    let role = (attribute(node, "AXRole") as? String) ?? ""
    let text = readStringValue(from: node)
    if !text.isEmpty {
      score += 100
      if text.count > 12 {
        score += 70
      }
      if text.count > 40 {
        score += 60
      }
    }

    if let description = (attribute(node, "AXDescription") as? String)?.lowercased(),
       description.contains("message") || description.contains("ask") || description.contains("chat") || description.contains("codex") || description.contains("task") || description.contains("run") {
      score += 80
    }

    if role == "AXTextArea" || role == "AXTextField" {
      score += 150
    } else if role == "AXGroup" || role == "AXLayoutArea" || role == "AXScrollArea" || role == "AXWebArea" {
      score += 40
    }

    let nearbyActionBoost = findNearbyActionButtonScore(for: node)
    score += nearbyActionBoost

    return score
  }

  private func findButtonMatch(in nodes: [AXUIElement], matching substrings: [String]) -> ButtonMatch? {
    for node in nodes {
      guard readStringValue(from: node, includeRoleDescription: true).isEmpty == false else {
        continue
      }

      let role = (attribute(node, "AXRole") as? String) ?? ""
      if !isButtonLikeRole(role) {
        continue
      }

      let label = readStringValue(from: node, includeRoleDescription: true).lowercased()
      if substrings.contains(where: { label.contains($0) }) {
        return ButtonMatch(
          element: node,
          label: label,
          enabled: (attribute(node, "AXEnabled") as? Bool) ?? true
        )
      }
    }

    return nil
  }

  private func isButtonLikeRole(_ role: String) -> Bool {
    role == "AXButton" || role == "AXMenuButton" || role == "AXPopUpButton" || role == "AXRadioButton" || role == "AXCheckBox"
  }

  private func isPotentialComposerSurface(_ node: AXUIElement) -> Bool {
    let role = (attribute(node, "AXRole") as? String) ?? ""
    let allowedRoles: Set<String> = ["AXTextArea", "AXTextField", "AXGroup", "AXLayoutArea", "AXScrollArea", "AXWebArea"]
    guard allowedRoles.contains(role) else {
      return false
    }

    let text = readStringValue(from: node)
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .lowercased()
    if text.count < 6 {
      return false
    }

    let blockedTerms = ["new chat", "history", "sidebar", "conversation", "messages"]
    if blockedTerms.contains(where: { text == $0 }) {
      return false
    }

    return true
  }

  private func findNearbyActionButtonScore(for node: AXUIElement) -> Double {
    guard let nodeFrame = frame(of: node) else {
      return 0
    }

    let actionTerms = ["run", "execute", "start", "send", "interrupt", "abort", "terminate", "cancel", "task", "codex"]
    let ancestorNames = ["AXParent", "AXParent"]
    var current: AXUIElement? = node
    var bestScore = 0.0

    for ancestorName in ancestorNames {
      current = current.flatMap { elementAttribute($0, ancestorName) }
      guard let container = current else {
        continue
      }

      for child in elementArrayAttribute(container, "AXChildren") {
        let role = (attribute(child, "AXRole") as? String) ?? ""
        if !isButtonLikeRole(role) {
          continue
        }

        let label = readStringValue(from: child, includeRoleDescription: true).lowercased()
        if !actionTerms.contains(where: { label.contains($0) }) {
          continue
        }

        guard let buttonFrame = frame(of: child) else {
          bestScore = max(bestScore, 80)
          continue
        }

        let distance = abs(buttonFrame.minY - nodeFrame.maxY) + abs(buttonFrame.maxX - nodeFrame.maxX)
        let score = max(40, 220 - (distance / 4))
        bestScore = max(bestScore, score)
      }
    }

    return bestScore
  }

  private func findVoiceRecordingIndicator(in nodes: [AXUIElement]) -> Bool {
    let voiceTerms = ["voice", "microphone", "mic", "record", "recording", "listening", "dictate", "speech"]
    let activeTerms = ["recording", "listening", "stop recording", "stop listening", "dictating", "stop dictation", "stop speaking"]

    for node in nodes {
      let label = readStringValue(from: node, includeRoleDescription: true).lowercased()
      if label.isEmpty {
        continue
      }

      let hasVoiceTerm = voiceTerms.contains(where: { label.contains($0) })
      let hasActiveTerm = activeTerms.contains(where: { label.contains($0) })
      if hasActiveTerm && (hasVoiceTerm || label.contains("stop recording") || label.contains("stop listening") || label.contains("stop dictation")) {
        return true
      }
    }

    return false
  }

  private func buildFingerprint(from nodes: [AXUIElement], excluding composer: AXUIElement?) -> String {
    let composerHash = composer.map(CFHash)
    let interestingRoles: Set<String> = [
      "AXStaticText",
      "AXButton",
      "AXMenuButton",
      "AXLink",
      "AXHeading",
      "AXTextField",
      "AXTextArea",
      "AXGroup",
      "AXLayoutArea",
      "AXWebArea"
    ]

    let parts = nodes.compactMap { node -> String? in
      if let composerHash, CFHash(node) == composerHash {
        return nil
      }

      let role = (attribute(node, "AXRole") as? String) ?? ""
      if !interestingRoles.contains(role) {
        return nil
      }

      let text = readStringValue(from: node, includeRoleDescription: true)
        .trimmingCharacters(in: .whitespacesAndNewlines)
      if text.isEmpty {
        return nil
      }

      return "\(role):\(text.prefix(80))"
    }

    return parts.prefix(40).joined(separator: "|")
  }

  private func isEditableElement(_ node: AXUIElement) -> Bool {
    let role = (attribute(node, "AXRole") as? String) ?? ""
    let editable = (attribute(node, "AXEditable") as? Bool) ?? false
    if editable {
      return true
    }

    return role == "AXTextArea" || role == "AXTextField"
  }

  private func readStringValue(from node: AXUIElement, includeRoleDescription: Bool = false) -> String {
    let values: [Any?] = [
      attribute(node, "AXValue"),
      attribute(node, "AXPlaceholderValue"),
      attribute(node, "AXTitle"),
      attribute(node, "AXDescription"),
      includeRoleDescription ? attribute(node, "AXRoleDescription") : nil,
      attribute(node, "AXHelp")
    ]

    for value in values {
      if let string = value as? String, !string.isEmpty {
        return string
      }
      if let attributed = value as? NSAttributedString, !attributed.string.isEmpty {
        return attributed.string
      }
    }

    return ""
  }

  private func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
    var value: CFTypeRef?
    let error = AXUIElementCopyAttributeValue(element, name as CFString, &value)
    guard error == .success else {
      return nil
    }
    return value
  }

  private func elementAttribute(_ element: AXUIElement, _ name: String) -> AXUIElement? {
    guard let value = attribute(element, name) else {
      return nil
    }

    return unsafeBitCast(value, to: AXUIElement.self)
  }

  private func elementArrayAttribute(_ element: AXUIElement, _ name: String) -> [AXUIElement] {
    (attribute(element, name) as? [AXUIElement]) ?? []
  }

  private func valueAttribute(_ element: AXUIElement, _ name: String) -> AXValue? {
    guard let value = attribute(element, name) else {
      return nil
    }

    return unsafeBitCast(value, to: AXValue.self)
  }

  private func frame(of element: AXUIElement) -> CGRect? {
    guard
      let positionValue = valueAttribute(element, "AXPosition"),
      let sizeValue = valueAttribute(element, "AXSize")
    else {
      return nil
    }

    var point = CGPoint.zero
    var size = CGSize.zero
    guard AXValueGetType(positionValue) == .cgPoint, AXValueGetType(sizeValue) == .cgSize else {
      return nil
    }

    guard AXValueGetValue(positionValue, .cgPoint, &point), AXValueGetValue(sizeValue, .cgSize, &size) else {
      return nil
    }

    return CGRect(origin: point, size: size)
  }
}

private extension WindowRef {
  init?(dictionary: [String: Any]?) {
    guard let dictionary else {
      return nil
    }

    let title = dictionary["title"] as? String ?? ""
    let index = dictionary["index"] as? Int ?? 0
    self.init(title: title, index: index)
  }
}

NativeMessagingHost().run()
