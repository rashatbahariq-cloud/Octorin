#!/usr/bin/env bash
# Builds the browser version of the factory app (needs Flutter 3.35 on PATH). Output: mobile/build/web, served by the API at /app/.
set -euo pipefail
cd "$(dirname "$0")/../mobile"
flutter pub get
flutter build web --release --no-web-resources-cdn --base-href /app/
echo "OK: mobile/build/web"
