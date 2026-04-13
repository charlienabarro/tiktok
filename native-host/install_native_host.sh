#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(/usr/bin/dirname "${BASH_SOURCE[0]}")" && /bin/pwd)"
BUILD_DIR="$ROOT_DIR/build"
BIN_PATH="$BUILD_DIR/TikTokWhileChatGPTNativeHost"
MANIFEST_DIR="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
MANIFEST_PATH="$MANIFEST_DIR/com.charlienabarro.tiktok_while_chatgpt_thinks.host.json"
EXTENSION_ID="ekofmofdmfoakgcpnnempgpdnofglceo"

/bin/mkdir -p "$BUILD_DIR"
/bin/mkdir -p "$MANIFEST_DIR"

/usr/bin/xcrun swiftc \
  "$ROOT_DIR/TikTokWhileChatGPTNativeHost.swift" \
  -framework AppKit \
  -framework ApplicationServices \
  -o "$BIN_PATH"

/bin/chmod +x "$BIN_PATH"

/bin/cat > "$MANIFEST_PATH" <<EOF
{
  "name": "com.charlienabarro.tiktok_while_chatgpt_thinks.host",
  "description": "Native helper for TikTok While ChatGPT Thinks.",
  "path": "$BIN_PATH",
  "type": "stdio",
  "allowed_origins": [
    "chrome-extension://$EXTENSION_ID/"
  ]
}
EOF

echo "Built native host at: $BIN_PATH"
echo "Installed Chrome native messaging manifest at: $MANIFEST_PATH"
echo "Reload the extension in chrome://extensions after this finishes."
