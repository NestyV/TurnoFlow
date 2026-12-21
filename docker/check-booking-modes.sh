#!/bin/sh
set -eu
cd /home/ryzenpc/projects/TurnoFlow

BASE=$(grep '^APP_BASE_URL=' .env | cut -d= -f2- | tr -d '\r')
ORIGIN="$BASE"
BOOT_EMAIL=$(grep '^PLATFORM_BOOTSTRAP_EMAIL=' .env | cut -d= -f2- | tr -d '\r')
BOOT_PASS=$(grep '^PLATFORM_BOOTSTRAP_PASSWORD=' .env | cut -d= -f2- | tr -d '\r')
WORKDIR="/tmp/turnoflow-booking-modes"
mkdir -p "$WORKDIR"

json_field() {
  python3 - "$1" "$2" <<'PY'
import json, sys
data = json.load(open(sys.argv[1], encoding="utf-8"))
cur = data
for key in sys.argv[2].split("."):
    cur = cur[int(key)] if key.isdigit() else cur[key]
print("true" if cur is True else "false" if cur is False else ("" if cur is None else cur))
PY
}

DATE=$(python3 - <<'PY'
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
tz = ZoneInfo("America/Argentina/Buenos_Aires")
day = datetime.now(tz).date() + timedelta(days=2)
while day.isoweekday() > 5:
    day += timedelta(days=1)
print(day.isoformat())
PY
)

utc_at() {
  python3 - "$DATE" "$1" <<'PY'
from datetime import datetime
from zoneinfo import ZoneInfo
import sys
local = datetime.fromisoformat(sys.argv[1] + "T" + sys.argv[2] + ":00").replace(tzinfo=ZoneInfo("America/Argentina/Buenos_Aires"))
print(local.astimezone(ZoneInfo("UTC")).strftime("%Y-%m-%dT%H:%M:%S.000Z"))
PY
}

cleanup_slug() {
  slug="$1"
  docker compose exec -T postgres psql -U turnoflow -d turnoflow -v ON_ERROR_STOP=1 <<SQL
DELETE FROM notification_jobs WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = '$slug');
DELETE FROM appointment_events WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = '$slug');
DELETE FROM idempotency_keys WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = '$slug');
DELETE FROM appointments WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = '$slug');
DELETE FROM customers WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = '$slug');
DELETE FROM schedule_exceptions WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = '$slug');
DELETE FROM schedules WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = '$slug');
DELETE FROM service_duration_rules WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = '$slug');
DELETE FROM service_attribute_options WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = '$slug');
DELETE FROM service_attributes WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = '$slug');
DELETE FROM services WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = '$slug');
DELETE FROM staff_profiles WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = '$slug');
DELETE FROM resources WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = '$slug');
DELETE FROM audit_log WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = '$slug');
DELETE FROM support_sessions WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = '$slug');
DELETE FROM subscription_events WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = '$slug');
DELETE FROM subscriptions WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = '$slug');
DELETE FROM notification_rules WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = '$slug');
DELETE FROM tenant_settings WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = '$slug');
DELETE FROM sessions WHERE user_id IN (
  SELECT m.user_id FROM memberships m JOIN tenants t ON t.id = m.tenant_id WHERE t.slug = '$slug'
);
DELETE FROM memberships WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = '$slug');
DELETE FROM users WHERE email LIKE 'modes-%@example.com'
  AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = users.id);
DELETE FROM tenants WHERE slug = '$slug';
SQL
}

curl -sf "$BASE/api/v1/health" | grep -q '"ok":true'
docker compose exec -T postgres psql -U turnoflow -d turnoflow -v ON_ERROR_STOP=1 -c \
  "delete from rate_limit_buckets where bucket_key like 'signup:%' or bucket_key like 'book:%' or bucket_key like 'availability:%';" >/dev/null
cleanup_slug modes-plus || true

curl -sf -c "$WORKDIR/platform.jar" -H "content-type: application/json" \
  -d "{\"email\":\"$BOOT_EMAIL\",\"password\":\"$BOOT_PASS\",\"portal\":\"platform\"}" \
  "$BASE/api/v1/auth/login" >/dev/null

curl -sf -o "$WORKDIR/signup.json" -H "content-type: application/json" \
  -d '{"businessName":"modes-plus","slug":"modes-plus","vertical":"barberia","phone":"+5491155550401","adminName":"Dueño","email":"modes-plus@example.com","password":"modes-password"}' \
  "$BASE/api/v1/public/signups" >/dev/null
TENANT=$(json_field "$WORKDIR/signup.json" tenantId)
curl -sf -b "$WORKDIR/platform.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -d '{"planCode":"plus","termCode":"m6","applyVerticalTemplate":true}' \
  "$BASE/api/v1/platform/tenants/$TENANT/subscription" >/dev/null
curl -sf -c "$WORKDIR/admin.jar" -H "content-type: application/json" \
  -d '{"email":"modes-plus@example.com","password":"modes-password","portal":"admin"}' \
  "$BASE/api/v1/auth/login" >/dev/null
docker compose exec -T postgres psql -U turnoflow -d turnoflow -v ON_ERROR_STOP=1 -c \
  "update tenant_settings set min_lead_minutes = 0 where tenant_id = '$TENANT';" >/dev/null

day=1
while [ "$day" -le 7 ]; do
  curl -sf -b "$WORKDIR/admin.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
    -d "{\"ownerType\":\"tenant\",\"weekday\":$day,\"startLocal\":\"09:00\",\"endLocal\":\"18:00\"}" \
    "$BASE/api/v1/admin/schedules" >/dev/null
  day=$((day + 1))
done

curl -sf -b "$WORKDIR/admin.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -d '{"email":"modes-staff-a@example.com","password":"modes-password","name":"Ana","displayName":"Ana"}' \
  "$BASE/api/v1/admin/staff" >/dev/null
curl -sf -b "$WORKDIR/admin.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -d '{"email":"modes-staff-b@example.com","password":"modes-password","name":"Luis","displayName":"Luis"}' \
  "$BASE/api/v1/admin/staff" >/dev/null

SERVICE=$(docker compose exec -T postgres psql -U turnoflow -d turnoflow -tA -c "select id from services where tenant_id = '$TENANT' limit 1;" | tr -d '\r')
STAFF_A=$(docker compose exec -T postgres psql -U turnoflow -d turnoflow -tA -c "select id from staff_profiles where tenant_id = '$TENANT' and display_name = 'Ana';" | tr -d '\r')
START_1000=$(utc_at 10:00)

echo "--- duration remains editable ---"
curl -sf -b "$WORKDIR/admin.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -X PATCH -d '{"baseDurationMinutes":45}' \
  "$BASE/api/v1/admin/services/$SERVICE" >/dev/null
curl -sf "$BASE/api/v1/public/tenants/modes-plus/availability?serviceId=$SERVICE&date=$DATE&staffId=$STAFF_A" > "$WORKDIR/av.json"
test "$(json_field "$WORKDIR/av.json" durationMinutes)" = "45"

echo "--- browse by time ---"
curl -sf "$BASE/api/v1/public/tenants/modes-plus/availability?serviceId=$SERVICE&date=$DATE" > "$WORKDIR/any.json"
python3 - "$WORKDIR/any.json" <<'PY'
import json, sys
slots = json.load(open(sys.argv[1], encoding="utf-8"))["slots"]
assert any(s["label"] == "10:00" for s in slots), slots
PY
curl -sf "$BASE/api/v1/public/tenants/modes-plus/availability?serviceId=$SERVICE&date=$DATE&start=$START_1000" > "$WORKDIR/who.json"
python3 - "$WORKDIR/who.json" <<'PY'
import json, sys
attendants = json.load(open(sys.argv[1], encoding="utf-8"))["attendants"]
names = sorted(a["staffName"] for a in attendants)
assert names == ["Ana", "Luis"], names
PY

echo "--- branding and assisted request ---"
curl -sf -b "$WORKDIR/admin.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -X PATCH -d '{"brandPrimary":"#112233","bookingMode":"assisted","publicIntro":"Barberia de prueba"}' \
  "$BASE/api/v1/admin/tenant" > "$WORKDIR/tenant.json"
test "$(json_field "$WORKDIR/tenant.json" bookingMode)" = "assisted"
curl -sf "$BASE/api/v1/public/tenants/modes-plus" > "$WORKDIR/pub.json"
test "$(json_field "$WORKDIR/pub.json" publicCta)" = "Solicitar turno"
test "$(json_field "$WORKDIR/pub.json" branding.primary)" = "#112233"

curl -sf -H "content-type: application/json" -H "origin: $ORIGIN" -H "Idempotency-Key: modes-request-1" \
  -d "{\"serviceId\":\"$SERVICE\",\"start\":\"$START_1000\",\"customerName\":\"Cliente\",\"customerPhone\":\"+5491155554401\"}" \
  "$BASE/api/v1/public/tenants/modes-plus/appointments" > "$WORKDIR/req.json"
test "$(json_field "$WORKDIR/req.json" status)" = "requested"
curl -sf "$BASE/api/v1/public/tenants/modes-plus/availability?serviceId=$SERVICE&date=$DATE&staffId=$STAFF_A" > "$WORKDIR/still.json"
python3 - "$WORKDIR/still.json" <<'PY'
import json, sys
labels = [s["label"] for s in json.load(open(sys.argv[1], encoding="utf-8"))["slots"]]
assert "10:00" in labels, labels
PY

APPT=$(json_field "$WORKDIR/req.json" id)
curl -sf -b "$WORKDIR/admin.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -d "{\"start\":\"$START_1000\",\"staffId\":\"$STAFF_A\"}" \
  "$BASE/api/v1/admin/appointments/$APPT/confirm" > "$WORKDIR/conf.json"
test "$(json_field "$WORKDIR/conf.json" status)" = "confirmed"
curl -sf "$BASE/api/v1/public/tenants/modes-plus/availability?serviceId=$SERVICE&date=$DATE&staffId=$STAFF_A" > "$WORKDIR/taken.json"
python3 - "$WORKDIR/taken.json" <<'PY'
import json, sys
labels = [s["label"] for s in json.load(open(sys.argv[1], encoding="utf-8"))["slots"]]
assert "10:00" not in labels, labels
PY

cleanup_slug modes-plus
echo booking_modes_ok
