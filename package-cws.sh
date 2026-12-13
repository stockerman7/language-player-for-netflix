#!/bin/bash
set -euo pipefail

# Build a clean Chrome Web Store submission ZIP containing only runtime extension files.
VERSION=$(node -p "require('./manifest.json').version")
OUTPUT="language-player-for-netflix-v${VERSION}.zip"

rm -f "$OUTPUT"

zip -r "$OUTPUT" manifest.json _locales icons src \
  -x "*.DS_Store" \
  -x "__MACOSX/*" \
  -x "*.map"

echo "Packaged: $OUTPUT ($(du -h "$OUTPUT" | cut -f1))"
