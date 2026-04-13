#!/bin/bash
set -euo pipefail

MANIFEST_PATH="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.charlienabarro.tiktok_while_chatgpt_thinks.host.json"

if [ -f "$MANIFEST_PATH" ]; then
  /bin/rm "$MANIFEST_PATH"
  echo "Removed native messaging manifest: $MANIFEST_PATH"
else
  echo "Native messaging manifest was not installed."
fi
