#!/bin/sh
set -eu
cd /home/ryzenpc/projects/TurnoFlow
i=1
while [ "$i" -le 12 ]; do
  code=$(curl -s -o /tmp/tf-health.json -w "%{http_code}" http://127.0.0.1:3080/api/v1/health || true)
  echo "try=$i status=$code body=$(cat /tmp/tf-health.json 2>/dev/null || true)"
  if [ "$code" = "200" ]; then
    break
  fi
  i=$((i + 1))
  sleep 5
done
echo "--- home ---"
curl -s -o /tmp/tf-home.html -w "home_status=%{http_code}\n" http://127.0.0.1:3080/
echo "--- worker ---"
docker compose logs worker --tail 40
echo "--- web ---"
docker compose logs web --tail 50
echo "--- pgbouncer version ---"
docker run --rm --entrypoint pgbouncer edoburu/pgbouncer:latest --version || true
echo "--- pools ---"
docker compose exec -T postgres psql -U turnoflow -d turnoflow -c "select usename, application_name, client_addr from pg_stat_activity where datname = 'turnoflow';"
