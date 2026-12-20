#!/bin/sh
# Builds pages-dist/ (site + bundled Worker as _worker.js). Then:  cd pages && npx wrangler pages deploy --branch main
set -e
rm -rf pages-dist .wb && mkdir pages-dist && cp -r public/. pages-dist/
npx wrangler deploy --dry-run --outdir .wb >/dev/null
cp .wb/index.js pages-dist/_worker.js
