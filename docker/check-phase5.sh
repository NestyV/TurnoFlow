#!/bin/sh
set -eu
cd /home/ryzenpc/projects/TurnoFlow

BASE=$(grep '^APP_BASE_URL=' .env | cut -d= -f2- | tr -d '\r')
ORIGIN="$BASE"
BOOT_EMAIL=$(grep '^PLATFORM_BOOTSTRAP_EMAIL=' .env | cut -d= -f2- | tr -d '\r')
BOOT_PASS=$(grep '^PLATFORM_BOOTSTRAP_PASSWORD=' .env | cut -d= -f2- | tr -d '\r')
WORKDIR="/tmp/turnoflow-phase5"
mkdir -p "$WORKDIR"

json_field() {
  python3 - "$1" "$2" <<'PY'
import json, sys
data = json.load(open(sys.argv[1], encoding="utf-8"))
cur = data
for key in sys.argv[2].split("."):
    cur = cur[int(key)] if key.isdigit() else cur[key]
print("true" if cur is True else "false" if cur is False else cur)
PY
}

cleanup() {
  docker compose exec -T postgres psql -U turnoflow -d turnoflow -v ON_ERROR_STOP=1 <<'SQL'
DELETE FROM notification_templates WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = 'phase5-shop');
DELETE FROM schedule_exceptions WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = 'phase5-shop');
DELETE FROM schedules WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = 'phase5-shop');
DELETE FROM service_duration_rules WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = 'phase5-shop');
DELETE FROM service_attribute_options WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = 'phase5-shop');
DELETE FROM service_attributes WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = 'phase5-shop');
DELETE FROM services WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = 'phase5-shop');
DELETE FROM staff_profiles WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = 'phase5-shop');
DELETE FROM resources WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = 'phase5-shop');
DELETE FROM audit_log WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = 'phase5-shop');
DELETE FROM support_sessions WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = 'phase5-shop');
DELETE FROM subscription_events WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = 'phase5-shop');
DELETE FROM subscriptions WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = 'phase5-shop');
DELETE FROM notification_rules WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = 'phase5-shop');
DELETE FROM tenant_settings WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = 'phase5-shop');
DELETE FROM memberships WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = 'phase5-shop');
DELETE FROM sessions WHERE user_id IN (
  SELECT id FROM users WHERE email IN ('phase5-owner@example.com', 'phase5-staff1@example.com', 'phase5-staff2@example.com')
);
DELETE FROM users WHERE email IN ('phase5-owner@example.com', 'phase5-staff1@example.com', 'phase5-staff2@example.com');
DELETE FROM tenants WHERE slug = 'phase5-shop';
SQL
}

echo "--- health ---"
curl -sf "$BASE/api/v1/health" | grep -q '"ok":true'
cleanup

echo "--- signup and activate basico ---"
signup_code=$(curl -s -o "$WORKDIR/signup.json" -w "%{http_code}" \
  -H "content-type: application/json" \
  -d '{
    "businessName":"Phase 5 Shop",
    "slug":"phase5-shop",
    "vertical":"barberia",
    "phone":"+5491155550202",
    "adminName":"Dueño Phase5",
    "email":"phase5-owner@example.com",
    "password":"phase5-password"
  }' \
  "$BASE/api/v1/public/signups")
test "$signup_code" = "201"
TENANT_ID=$(json_field "$WORKDIR/signup.json" tenantId)

curl -sf -c "$WORKDIR/platform.jar" -H "content-type: application/json" \
  -d "{\"email\":\"$BOOT_EMAIL\",\"password\":\"$BOOT_PASS\",\"portal\":\"platform\"}" \
  "$BASE/api/v1/auth/login" >/dev/null
curl -sf -b "$WORKDIR/platform.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -d '{"planCode":"basico","termCode":"m6","applyVerticalTemplate":true}' \
  "$BASE/api/v1/platform/tenants/$TENANT_ID/subscription" >/dev/null

curl -sf -c "$WORKDIR/admin.jar" -H "content-type: application/json" \
  -d '{"email":"phase5-owner@example.com","password":"phase5-password","portal":"admin"}' \
  "$BASE/api/v1/auth/login" >/dev/null

curl -sf -b "$WORKDIR/admin.jar" "$BASE/api/v1/admin/entitlements" > "$WORKDIR/ent.json"
test "$(json_field "$WORKDIR/ent.json" features.staff_limit)" = "1"
test "$(json_field "$WORKDIR/ent.json" features.duration_mode)" = "simple"

echo "--- basico rejects plus attribute, second staff, custom template ---"
SERVICE_ID=$(docker compose exec -T postgres psql -U turnoflow -d turnoflow -tA -c \
  "select id from services where tenant_id = '$TENANT_ID' limit 1;" | tr -d '\r')
test -n "$SERVICE_ID"

attr_code=$(curl -s -o "$WORKDIR/attr.json" -w "%{http_code}" \
  -b "$WORKDIR/admin.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -d '{"key":"vehicle_type","label":"Tipo","valueType":"enum","tier":"plus"}' \
  "$BASE/api/v1/admin/services/$SERVICE_ID/attributes")
test "$attr_code" = "403"
test "$(json_field "$WORKDIR/attr.json" error.code)" = "PLAN_LIMIT"

staff1=$(curl -s -o "$WORKDIR/staff1.json" -w "%{http_code}" \
  -b "$WORKDIR/admin.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -d '{"email":"phase5-staff1@example.com","password":"phase5-password","name":"Ana","displayName":"Ana"}' \
  "$BASE/api/v1/admin/staff")
test "$staff1" = "201"

staff2=$(curl -s -o "$WORKDIR/staff2.json" -w "%{http_code}" \
  -b "$WORKDIR/admin.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -d '{"email":"phase5-staff2@example.com","password":"phase5-password","name":"Luis","displayName":"Luis"}' \
  "$BASE/api/v1/admin/staff")
test "$staff2" = "403"
test "$(json_field "$WORKDIR/staff2.json" error.code)" = "PLAN_LIMIT"

tpl=$(curl -s -o "$WORKDIR/tpl.json" -w "%{http_code}" \
  -b "$WORKDIR/admin.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -d '{"kind":"confirmation","body":"Hola {{customer_name}}"}' \
  "$BASE/api/v1/admin/notification-templates")
test "$tpl" = "403"
test "$(json_field "$WORKDIR/tpl.json" error.code)" = "PLAN_LIMIT"

echo "--- overnight schedule rejected ---"
night=$(curl -s -o "$WORKDIR/night.json" -w "%{http_code}" \
  -b "$WORKDIR/admin.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -d '{"ownerType":"tenant","weekday":1,"startLocal":"22:00","endLocal":"02:00"}' \
  "$BASE/api/v1/admin/schedules")
test "$night" = "400"
test "$(json_field "$WORKDIR/night.json" error.code)" = "VALIDATION_ERROR"

ok_sched=$(curl -s -o "$WORKDIR/sched.json" -w "%{http_code}" \
  -b "$WORKDIR/admin.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -d '{"ownerType":"tenant","weekday":1,"startLocal":"09:00","endLocal":"18:00"}' \
  "$BASE/api/v1/admin/schedules")
test "$ok_sched" = "201"

echo "--- cleanup ---"
cleanup
echo phase5_ok
