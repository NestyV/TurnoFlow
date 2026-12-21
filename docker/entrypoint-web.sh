#!/bin/sh
set -eu
cd /app
node packages/db/dist/migrate.js
node packages/db/dist/bootstrap.js
cd /app/apps/web
exec node ./node_modules/next/dist/bin/next start -H 0.0.0.0 -p 3000
