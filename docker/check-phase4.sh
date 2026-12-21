#!/bin/sh
set -eu
cd /home/ryzenpc/projects/TurnoFlow

BASE=$(grep '^APP_BASE_URL=' .env | cut -d= -f2- | tr -d '\r')
ORIGIN="$BASE"
BOOT_EMAIL=$(grep '^PLATFORM_BOOTSTRAP_EMAIL=' .env | cut -d= -f2- | tr -d '\r')
BOOT_PASS=$(grep '^PLATFORM_BOOTSTRAP_PASSWORD=' .env | cut -d= -f2- | tr -d '\r')
WORKDIR="/tmp/turnoflow-phase4"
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

echo "--- health ---"
curl -sf "$BASE/api/v1/health" | grep -q '"ok":true'

docker compose exec -T postgres psql -U turnoflow -d turnoflow -v ON_ERROR_STOP=1 <<'SQL'
DELETE FROM audit_log WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = 'phase4-shop');
DELETE FROM support_sessions WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = 'phase4-shop');
DELETE FROM subscription_events WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = 'phase4-shop');
DELETE FROM subscriptions WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = 'phase4-shop');
DELETE FROM notification_rules WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = 'phase4-shop');
DELETE FROM tenant_settings WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = 'phase4-shop');
DELETE FROM memberships WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = 'phase4-shop');
DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email = 'phase4-owner@example.com');
DELETE FROM users WHERE email = 'phase4-owner@example.com';
DELETE FROM tenants WHERE slug = 'phase4-shop';
SQL

echo "--- signup ignores plan ---"
signup_code=$(curl -s -o "$WORKDIR/signup.json" -w "%{http_code}" \
  -H "content-type: application/json" \
  -d '{
    "businessName":"Phase 4 Shop",
    "slug":"phase4-shop",
    "vertical":"barberia",
    "phone":"+5491155550101",
    "adminName":"Dueño Phase4",
    "email":"phase4-owner@example.com",
    "password":"phase4-password",
    "planCode":"full",
    "status":"active",
    "platformRole":"super_admin"
  }' \
  "$BASE/api/v1/public/signups")
test "$signup_code" = "201"
test "$(json_field "$WORKDIR/signup.json" status)" = "pending_activation"
test "$(json_field "$WORKDIR/signup.json" publicBookingEnabled)" = "false"
TENANT_ID=$(json_field "$WORKDIR/signup.json" tenantId)

docker compose exec -T postgres psql -U turnoflow -d turnoflow -v ON_ERROR_STOP=1 -c \
  "select status, public_booking_enabled from tenants where id = '$TENANT_ID';" | grep -q pending_activation
subs=$(docker compose exec -T postgres psql -U turnoflow -d turnoflow -tA -c \
  "select count(*) from subscriptions where tenant_id = '$TENANT_ID';")
test "$subs" = "0"
role=$(docker compose exec -T postgres psql -U turnoflow -d turnoflow -tA -c \
  "select coalesce(platform_role,'') from users where email = 'phase4-owner@example.com';")
test "$role" = ""

echo "--- platform login and activate m6 basico ---"
curl -sf -c "$WORKDIR/platform.jar" -H "content-type: application/json" \
  -d "{\"email\":\"$BOOT_EMAIL\",\"password\":\"$BOOT_PASS\",\"portal\":\"platform\"}" \
  "$BASE/api/v1/auth/login" >/dev/null
curl -sf -b "$WORKDIR/platform.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -d '{"planCode":"basico","termCode":"m6"}' \
  "$BASE/api/v1/platform/tenants/$TENANT_ID/subscription" > "$WORKDIR/sub.json"
test "$(json_field "$WORKDIR/sub.json" effectiveStatus)" = "operativa"
test "$(json_field "$WORKDIR/sub.json" subscription.planCode)" = "basico"
test "$(json_field "$WORKDIR/sub.json" subscription.termCode)" = "m6"
test "$(json_field "$WORKDIR/sub.json" status)" = "active"

echo "--- support session audit and header ---"
RULE_ID=$(docker compose exec -T postgres psql -U turnoflow -d turnoflow -tA -c \
  "select id from notification_rules where tenant_id = '$TENANT_ID' and kind = 'confirmation' limit 1;")
curl -sf -b "$WORKDIR/platform.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -d '{"reason":"Carga inicial del negocio"}' \
  "$BASE/api/v1/platform/tenants/$TENANT_ID/support-sessions" > "$WORKDIR/support.json"
SUPPORT_ID=$(json_field "$WORKDIR/support.json" id)

missing_code=$(curl -s -o "$WORKDIR/missing-header.json" -w "%{http_code}" \
  -b "$WORKDIR/platform.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -X PATCH -d '{"enabled":false}' \
  "$BASE/api/v1/admin/notification-rules/$RULE_ID")
test "$missing_code" = "403"

patch_code=$(curl -s -o "$WORKDIR/support-patch.json" -w "%{http_code}" \
  -b "$WORKDIR/platform.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -H "X-Support-Session: $SUPPORT_ID" \
  -X PATCH -d '{"enabled":false}' \
  "$BASE/api/v1/admin/notification-rules/$RULE_ID")
test "$patch_code" = "200"
audit=$(docker compose exec -T postgres psql -U turnoflow -d turnoflow -tA -c \
  "select count(*) from audit_log where support_session_id = '$SUPPORT_ID' and entity = 'notification_rule';")
test "$audit" = "1"

docker compose exec -T postgres psql -U turnoflow -d turnoflow -v ON_ERROR_STOP=1 -c \
  "update support_sessions set expires_at = now() - interval '1 minute' where id = '$SUPPORT_ID';"
expired_code=$(curl -s -o "$WORKDIR/expired.json" -w "%{http_code}" \
  -b "$WORKDIR/platform.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -H "X-Support-Session: $SUPPORT_ID" \
  -X PATCH -d '{"enabled":true}' \
  "$BASE/api/v1/admin/notification-rules/$RULE_ID")
test "$expired_code" = "403"

echo "--- cleanup ---"
docker compose exec -T postgres psql -U turnoflow -d turnoflow -v ON_ERROR_STOP=1 <<SQL
DELETE FROM audit_log WHERE tenant_id = '$TENANT_ID';
DELETE FROM support_sessions WHERE tenant_id = '$TENANT_ID';
DELETE FROM subscription_events WHERE tenant_id = '$TENANT_ID';
DELETE FROM subscriptions WHERE tenant_id = '$TENANT_ID';
DELETE FROM notification_rules WHERE tenant_id = '$TENANT_ID';
DELETE FROM tenant_settings WHERE tenant_id = '$TENANT_ID';
DELETE FROM memberships WHERE tenant_id = '$TENANT_ID';
DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email = 'phase4-owner@example.com');
DELETE FROM users WHERE email = 'phase4-owner@example.com';
DELETE FROM tenants WHERE id = '$TENANT_ID';
SQL

echo phase4_ok
