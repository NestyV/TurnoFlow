#!/bin/sh
set -eu
cd /home/ryzenpc/projects/TurnoFlow
docker compose exec -T postgres \
  psql -U turnoflow -d turnoflow -v ON_ERROR_STOP=1 -f - \
  < docker/check-phase2.sql
echo phase2_ok
