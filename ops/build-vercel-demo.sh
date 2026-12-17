#!/usr/bin/env bash
# Builds a self-contained folder for a FREE DEMO deployment on Vercel (API as one serverless function + the Flutter web build).
# Usage: ops/build-vercel-demo.sh <output-dir>      (needs backend/node_modules and mobile/build/web)
# Known demo limits: no Chromium (Arabic PDFs fail), uploads are not persistent, no weekly scheduler, request bodies <= 4.5 MB.
set -euo pipefail
OUT="${1:?output dir}"; ROOT="$(cd "$(dirname "$0")/.." && pwd)"
rm -rf "$OUT"; mkdir -p "$OUT/api" "$OUT/web"
cd "$ROOT/backend"; export NODE_PATH="$ROOT/backend/node_modules"
npx esbuild "$ROOT/ops/vercel/entry.ts" --bundle --platform=node --format=esm --target=node22 --external:playwright-core --external:@fontsource/* --banner:js="import {createRequire as __cr} from 'node:module'; const require = __cr(import.meta.url);" --outfile="$OUT/api/index.mjs" --log-level=warning
npx esbuild "$ROOT/ops/vercel/setup.ts" --bundle --platform=node --format=esm --target=node22 --external:playwright-core --external:@fontsource/* --banner:js="import {createRequire as __cr} from 'node:module'; const require = __cr(import.meta.url);" --outfile="$OUT/api/setup.mjs" --log-level=warning
cp -r "$ROOT/backend/migrations" "$OUT/migrations"
cp -r "$ROOT/mobile/build/web/." "$OUT/web/"
node -e '
const p=require("./package.json");const d={...p.dependencies};
require("fs").writeFileSync(process.argv[1]+"/package.json",JSON.stringify({name:"octorin-demo",private:true,type:"module",engines:{node:"22.x"},dependencies:d},null,2));
' "$OUT"
cat > "$OUT/vercel.json" <<'JSON'
{
  "functions": {
    "api/index.mjs": { "includeFiles": "{web/**,node_modules/@fontsource/noto-naskh-arabic/**}", "maxDuration": 30, "memory": 1024 },
    "api/setup.mjs": { "includeFiles": "migrations/**", "maxDuration": 60 }
  },
  "rewrites": [ { "source": "/((?!api/setup).*)", "destination": "/api/index.mjs" } ]
}
JSON
echo "built $OUT"
