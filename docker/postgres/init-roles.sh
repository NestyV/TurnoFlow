#!/bin/sh
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v app_pw="$APP_DB_PASSWORD" \
  -v mig_pw="$MIGRATOR_DB_PASSWORD" <<'SQL'
SELECT format('CREATE ROLE turnoflow_app LOGIN PASSWORD %L', :'app_pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnoflow_app') \gexec

SELECT format('CREATE ROLE turnoflow_migrator LOGIN BYPASSRLS PASSWORD %L', :'mig_pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnoflow_migrator') \gexec

GRANT CONNECT ON DATABASE turnoflow TO turnoflow_app, turnoflow_migrator;
GRANT CREATE ON DATABASE turnoflow TO turnoflow_migrator;
GRANT USAGE, CREATE ON SCHEMA public TO turnoflow_migrator;
GRANT USAGE ON SCHEMA public TO turnoflow_app;
SQL
