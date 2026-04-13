# TikTok While ChatGPT Thinks

Manifest V3 Chrome extension plus a macOS native helper.

It watches supported AI surfaces for a freshly submitted prompt, waits `2s` by default, switches you to a configured destination if the AI is still generating, then forces focus back to the original ChatGPT, Codex, or Claude browser tab or desktop app window when generation clearly finishes.

## Supported AI sites and apps

- ChatGPT web on `https://chatgpt.com/*`
- ChatGPT web on `https://chat.openai.com/*`
- Codex web on `https://chatgpt.com/codex*`
- Claude web on `https://claude.ai/*`
- ChatGPT macOS desktop app via native helper
- Codex macOS desktop app via native helper

## Supported destination modes

- TikTok preset on `https://www.tiktok.com/*`
- Instagram preset on `https://www.instagram.com/*`
- Custom URL mode for any user-entered `https://` destination

Preset tabs are reused if one already exists. Custom URLs reuse an existing tab with the same normalized origin and pathname when possible.

## What is included

- MV3 Chrome extension with popup and options UI
- Background session/state manager with persisted per-origin cycles
- Dedicated ChatGPT detector module
- Dedicated Codex detector module
- Dedicated Claude detector module
- TikTok playback content script
- Instagram playback content script
- macOS native messaging helper in [`native-host/TikTokWhileChatGPTNativeHost.swift`](/Users/charlienabarro/Desktop/Tiktok/native-host/TikTokWhileChatGPTNativeHost.swift)

## Install the Chrome extension

1. Open Chrome and go to `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select `/Users/charlienabarro/Desktop/Tiktok`.
5. Pin the extension if you want quick access to the popup.
6. Open the popup and turn the master toggle on.

## Install the desktop app helper

The ChatGPT and Codex macOS apps cannot be observed directly by a Chrome extension, so desktop app support uses a native helper plus Chrome native messaging.

```bash
cd /Users/charlienabarro/Desktop/Tiktok/native-host
bash install_native_host.sh
```

Then:

1. Reload the extension in `chrome://extensions`.
2. Grant Accessibility access to the helper if macOS prompts.
3. Open the popup and confirm the helper status no longer reports a permission or installation problem.

## How return tracking works

- Every prompt cycle is keyed to its original AI origin tab or native app plus a `submissionId`.
- The background worker persists the active cycle in `chrome.storage.session`, so worker sleep/wake does not immediately lose the cycle.
- AI detectors and the native helper emit `prompt-submitted`, `generation-started`, `generation-progress`, and `generation-finished` events.
- Switching away is based on the stored origin session, not on which tab is currently focused.
- Returning is also based on the stored origin session, so manually checking the AI tab, leaving it again, or switching to unrelated tabs does not end the cycle.
- Finish detection uses explicit settle logic plus recent-progress tracking to avoid switching back too early on tiny final DOM changes.

## Reliability fixes in this upgrade

- Added per-cycle progress tracking so background state stays tied to the originating AI tab or app instead of focus state.
- Fixed browser event routing so site events are handled using the real site id instead of being normalized to ChatGPT.
- Snapshotted the chosen destination into each active cycle so changing the popup mid-cycle does not break the return path.
- Added origin/destination tab move tracking so moving tabs between windows does not break switch-back.
- Generalized desktop app handling so the helper can report ChatGPT and Codex separately.

## Manual test plan

### Browser flows

1. Load the unpacked extension and turn it on.
2. In the popup, try each destination mode:
   - TikTok
   - Instagram
   - Custom URL with a valid `https://` URL
3. Click **Test switch** for each destination.
   - Expected: Chrome switches away and returns after about 2 seconds.
4. On ChatGPT web, submit a short prompt.
   - Expected: no switch away.
5. On ChatGPT web, submit a longer prompt.
   - Expected: switch away after the delay, then return to the exact original tab.
6. On Codex web at `chatgpt.com/codex`, repeat the short and long prompt tests.
7. On Claude web, run one longer prompt regression test.

### Manual tab switching during generation

1. Start a long prompt on ChatGPT or Codex.
2. Let the extension switch away.
3. Manually visit the original AI tab to check progress.
4. Leave it again for another tab or window before generation finishes.
   - Expected: the extension still forces focus back to that exact original AI tab/window when generation really finishes.

### Edge cases

1. Move the origin AI tab to another Chrome window while it is generating.
   - Expected: switch-back still targets the moved tab.
2. Close the destination tab mid-cycle.
   - Expected: the cycle still cleans up safely.
3. Refresh the origin AI tab mid-cycle.
   - Expected: the active cycle is cancelled cleanly.
4. Start prompts in multiple supported AI tabs.
   - Expected: each tab keeps its own cycle and the latest submission in a tab supersedes stale state.

### Desktop apps

1. Submit a long prompt in ChatGPT.app.
   - Expected: switch away after the delay and return when the answer finishes.
2. If Codex.app is installed, repeat the same test there.
3. If Codex.app is not installed:
   - Expected: helper stays connected and browser support still works.

## Known limitations and fragile selectors

- ChatGPT, Codex web, and Claude detection are still DOM-driven. OpenAI or Anthropic UI changes can break selectors or button-label heuristics.
- Codex web currently lives inside the ChatGPT shell, so the Codex detector intentionally uses broad fallback selectors around composer, stop, and run/send controls.
- Desktop app support depends on macOS Accessibility output. If ChatGPT.app or Codex.app changes its accessibility tree significantly, the helper may need tuning.
- The custom destination mode does not promise autoplay or media control. It only guarantees the away/back flow.
- TikTok and Instagram playback still depend on browser autoplay rules.

## What I validated locally

- `manifest.json` parses cleanly with `python3 -m json.tool`.
- The updated JavaScript files parse cleanly with `jsc`.
- The native helper compiles successfully with `swiftc`.
- The native helper protocol returns separate `app-status` payloads for `chatgpt-desktop` and `codex-desktop`.
- I rebuilt and reinstalled the native helper locally.
- I attempted a live Chrome smoke check with the unpacked extension, but branded Google Chrome still did not expose a reliable automation surface from this environment, so the remaining end-to-end validation needs to be done in a normal interactive Chrome session.
