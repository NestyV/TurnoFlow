#!/bin/sh
set -eu
cd /home/ryzenpc/projects/TurnoFlow

BASE=$(grep '^APP_BASE_URL=' .env | cut -d= -f2- | tr -d '\r')
ORIGIN="$BASE"
BOOT_EMAIL=$(grep '^PLATFORM_BOOTSTRAP_EMAIL=' .env | cut -d= -f2- | tr -d '\r')
BOOT_PASS=$(grep '^PLATFORM_BOOTSTRAP_PASSWORD=' .env | cut -d= -f2- | tr -d '\r')
WORKDIR="/tmp/turnoflow-phase6"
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
DELETE FROM notification_templates WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = '$slug');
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
DELETE FROM users WHERE email LIKE 'phase6-%@example.com'
  AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = users.id);
DELETE FROM tenants WHERE slug = '$slug';
SQL
}

echo "--- health ---"
curl -sf "$BASE/api/v1/health" | grep -q '"ok":true'
docker compose exec -T postgres psql -U turnoflow -d turnoflow -v ON_ERROR_STOP=1 -c \
  "delete from rate_limit_buckets where bucket_key like 'signup:%' or bucket_key like 'book:%' or bucket_key like 'availability:%' or bucket_key like 'cancel:%' or bucket_key like 'reschedule:%';" >/dev/null
for slug in phase6-barber phase6-wash phase6-full phase6-resto phase6-cap; do
  cleanup_slug "$slug" || true
done

curl -sf -c "$WORKDIR/platform.jar" -H "content-type: application/json" \
  -d "{\"email\":\"$BOOT_EMAIL\",\"password\":\"$BOOT_PASS\",\"portal\":\"platform\"}" \
  "$BASE/api/v1/auth/login" >/dev/null

setup_shop() {
  slug="$1"
  vertical="$2"
  plan="$3"
  email="$4"
  curl -sf -o "$WORKDIR/signup.json" -H "content-type: application/json" \
    -d "{\"businessName\":\"$slug\",\"slug\":\"$slug\",\"vertical\":\"$vertical\",\"phone\":\"+54911555503${5}\",\"adminName\":\"Dueño\",\"email\":\"$email\",\"password\":\"phase6-password\"}" \
    "$BASE/api/v1/public/signups" >/dev/null
  tenant=$(json_field "$WORKDIR/signup.json" tenantId)
  curl -sf -b "$WORKDIR/platform.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
    -d "{\"planCode\":\"$plan\",\"termCode\":\"m6\",\"applyVerticalTemplate\":true}" \
    "$BASE/api/v1/platform/tenants/$tenant/subscription" >/dev/null
  curl -sf -c "$WORKDIR/$slug.jar" -H "content-type: application/json" \
    -d "{\"email\":\"$email\",\"password\":\"phase6-password\",\"portal\":\"admin\"}" \
    "$BASE/api/v1/auth/login" >/dev/null
  docker compose exec -T postgres psql -U turnoflow -d turnoflow -v ON_ERROR_STOP=1 -c \
    "update tenant_settings set min_lead_minutes = 0 where tenant_id = '$tenant';" >/dev/null
  echo "$tenant"
}

week_hours() {
  jar="$1"
  day=1
  while [ "$day" -le 7 ]; do
    curl -sf -b "$WORKDIR/$jar.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
      -d "{\"ownerType\":\"tenant\",\"weekday\":$day,\"startLocal\":\"09:00\",\"endLocal\":\"18:00\"}" \
      "$BASE/api/v1/admin/schedules" >/dev/null
    day=$((day + 1))
  done
}

echo "--- 10.1 barberia ---"
BARBER=$(setup_shop phase6-barber barberia basico phase6-barber@example.com 01)
week_hours phase6-barber
curl -sf -b "$WORKDIR/phase6-barber.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -d '{"email":"phase6-barber-staff@example.com","password":"phase6-password","name":"Ana","displayName":"Ana"}' \
  "$BASE/api/v1/admin/staff" >/dev/null
SERVICE=$(docker compose exec -T postgres psql -U turnoflow -d turnoflow -tA -c "select id from services where tenant_id = '$BARBER' limit 1;" | tr -d '\r')
STAFF=$(docker compose exec -T postgres psql -U turnoflow -d turnoflow -tA -c "select id from staff_profiles where tenant_id = '$BARBER' limit 1;" | tr -d '\r')
START_0900=$(utc_at 09:00)
START_0930=$(utc_at 09:30)
START_1100=$(utc_at 11:00)

curl -sf -H "content-type: application/json" -H "origin: $ORIGIN" -H "Idempotency-Key: phase6-barber-0900" \
  -d "{\"serviceId\":\"$SERVICE\",\"staffId\":\"$STAFF\",\"start\":\"$START_0900\",\"customerName\":\"Uno\",\"customerPhone\":\"+5491155551001\"}" \
  "$BASE/api/v1/public/tenants/phase6-barber/appointments" > "$WORKDIR/book0900.json"

curl -sf "$BASE/api/v1/public/tenants/phase6-barber/availability?serviceId=$SERVICE&date=$DATE&staffId=$STAFF" > "$WORKDIR/av1.json"
python3 - "$WORKDIR/av1.json" <<'PY'
import json, sys
slots = json.load(open(sys.argv[1], encoding="utf-8"))["slots"]
labels = [s["label"] for s in slots]
assert "09:00" not in labels, labels
assert "09:30" in labels, labels
PY

curl -s -o "$WORKDIR/c1.json" -w "%{http_code}" -H "content-type: application/json" -H "origin: $ORIGIN" -H "Idempotency-Key: phase6-barber-0930a" \
  -d "{\"serviceId\":\"$SERVICE\",\"staffId\":\"$STAFF\",\"start\":\"$START_0930\",\"customerName\":\"Dos\",\"customerPhone\":\"+5491155551002\"}" \
  "$BASE/api/v1/public/tenants/phase6-barber/appointments" > "$WORKDIR/c1.code" &
curl -s -o "$WORKDIR/c2.json" -w "%{http_code}" -H "content-type: application/json" -H "origin: $ORIGIN" -H "Idempotency-Key: phase6-barber-0930b" \
  -d "{\"serviceId\":\"$SERVICE\",\"staffId\":\"$STAFF\",\"start\":\"$START_0930\",\"customerName\":\"Tres\",\"customerPhone\":\"+5491155551003\"}" \
  "$BASE/api/v1/public/tenants/phase6-barber/appointments" > "$WORKDIR/c2.code" &
wait
code1=$(cat "$WORKDIR/c1.code")
code2=$(cat "$WORKDIR/c2.code")
python3 - "$code1" "$code2" "$BARBER" <<'PY'
import sys
codes = sorted([sys.argv[1], sys.argv[2]])
assert codes == ["201", "409"], codes
PY
confirmed=$(docker compose exec -T postgres psql -U turnoflow -d turnoflow -tA -c \
  "select count(*) from appointments where tenant_id = '$BARBER' and status = 'confirmed' and service_starts_at = '$START_0930';" | tr -d '\r')
test "$confirmed" = "1"

echo "--- 10.6 cancel frees 09:00 ---"
TOKEN=$(json_field "$WORKDIR/book0900.json" manageToken)
curl -sf -H "origin: $ORIGIN" -X POST "$BASE/api/v1/public/appointments/$TOKEN/cancel" >/dev/null
curl -sf "$BASE/api/v1/public/tenants/phase6-barber/availability?serviceId=$SERVICE&date=$DATE&staffId=$STAFF" > "$WORKDIR/av2.json"
python3 - "$WORKDIR/av2.json" <<'PY'
import json, sys
labels = [s["label"] for s in json.load(open(sys.argv[1], encoding="utf-8"))["slots"]]
assert "09:00" in labels, labels
PY

echo "--- 10.7 reschedule ---"
# 09:30 winner already booked; book 10:00 then move to 11:00
START_1000=$(utc_at 10:00)
curl -sf -H "content-type: application/json" -H "origin: $ORIGIN" -H "Idempotency-Key: phase6-barber-1000" \
  -d "{\"serviceId\":\"$SERVICE\",\"staffId\":\"$STAFF\",\"start\":\"$START_1000\",\"customerName\":\"Cuatro\",\"customerPhone\":\"+5491155551004\"}" \
  "$BASE/api/v1/public/tenants/phase6-barber/appointments" > "$WORKDIR/book1000.json"
TOKEN1000=$(json_field "$WORKDIR/book1000.json" manageToken)
APPT1000=$(json_field "$WORKDIR/book1000.json" id)
curl -sf -H "content-type: application/json" -H "origin: $ORIGIN" \
  -d "{\"start\":\"$START_1100\"}" \
  "$BASE/api/v1/public/appointments/$TOKEN1000/reschedule" >/dev/null
curl -sf "$BASE/api/v1/public/tenants/phase6-barber/availability?serviceId=$SERVICE&date=$DATE&staffId=$STAFF" > "$WORKDIR/av3.json"
python3 - "$WORKDIR/av3.json" <<'PY'
import json, sys
labels = [s["label"] for s in json.load(open(sys.argv[1], encoding="utf-8"))["slots"]]
assert "10:00" in labels, labels
assert "11:00" not in labels, labels
PY
old_pending=$(docker compose exec -T postgres psql -U turnoflow -d turnoflow -tA -c \
  "select count(*) from notification_jobs where appointment_id = '$APPT1000' and kind = 'reminder' and status = 'pending' and dedupe_key like '%:1';" | tr -d '\r')
new_pending=$(docker compose exec -T postgres psql -U turnoflow -d turnoflow -tA -c \
  "select count(*) from notification_jobs where appointment_id = '$APPT1000' and kind = 'reminder' and status = 'pending' and dedupe_key like '%:2';" | tr -d '\r')
resched=$(docker compose exec -T postgres psql -U turnoflow -d turnoflow -tA -c \
  "select count(*) from notification_jobs where appointment_id = '$APPT1000' and kind = 'reschedule';" | tr -d '\r')
test "$old_pending" = "0"
test "$new_pending" != "0"
test "$resched" = "1"

echo "--- 10.2 lavadero params ---"
WASH=$(setup_shop phase6-wash lavadero plus phase6-wash@example.com 02)
week_hours phase6-wash
WSERVICE=$(docker compose exec -T postgres psql -U turnoflow -d turnoflow -tA -c "select id from services where tenant_id = '$WASH' limit 1;" | tr -d '\r')
WRES=$(docker compose exec -T postgres psql -U turnoflow -d turnoflow -tA -c "select id from resources where tenant_id = '$WASH' limit 1;" | tr -d '\r')
ATTR=$(python3 - <<'PY'
import json, urllib.parse
print(urllib.parse.quote(json.dumps({"vehicle_type":"suv","engine_wash": True})))
PY
)
curl -sf "$BASE/api/v1/public/tenants/phase6-wash/availability?serviceId=$WSERVICE&date=$DATE&resourceId=$WRES&attributes=$ATTR" > "$WORKDIR/avw.json"
python3 - "$WORKDIR/avw.json" <<'PY'
import json, sys
data = json.load(open(sys.argv[1], encoding="utf-8"))
assert data["durationMinutes"] == 65, data
assert data["priceMinor"] == 1300000, data
labels = [s["label"] for s in data["slots"]]
assert "16:00" in labels, labels
assert "17:00" not in labels, labels
PY

echo "--- 10.3 advanced buffers ---"
FULL=$(setup_shop phase6-full lavadero full phase6-full@example.com 03)
week_hours phase6-full
FSERVICE=$(docker compose exec -T postgres psql -U turnoflow -d turnoflow -tA -c "select id from services where tenant_id = '$FULL' limit 1;" | tr -d '\r')
FRES=$(docker compose exec -T postgres psql -U turnoflow -d turnoflow -tA -c "select id from resources where tenant_id = '$FULL' limit 1;" | tr -d '\r')
curl -sf -b "$WORKDIR/phase6-full.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -X PATCH -d '{"bufferAfterMinutes":10}' \
  "$BASE/api/v1/admin/services/$FSERVICE" >/dev/null
curl -sf -b "$WORKDIR/phase6-full.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -d '{"priority":10,"condition":{"all":[{"attr":"vehicle_type","eq":"pickup"},{"attr":"engine_wash","eq":true}]},"effect":"set_minutes","minutes":80}' \
  "$BASE/api/v1/admin/services/$FSERVICE/duration-rules" >/dev/null
PICKUP=$(python3 - <<'PY'
import json, urllib.parse
print(urllib.parse.quote(json.dumps({"vehicle_type":"pickup","engine_wash": False})))
PY
)
curl -sf "$BASE/api/v1/public/tenants/phase6-full/availability?serviceId=$FSERVICE&date=$DATE&resourceId=$FRES&attributes=$PICKUP" > "$WORKDIR/avf.json"
python3 - "$WORKDIR/avf.json" <<'PY'
import json, sys
data = json.load(open(sys.argv[1], encoding="utf-8"))
assert data["durationMinutes"] == 50, data
labels = [s["label"] for s in data["slots"]]
assert "17:00" in labels, labels
assert "17:15" not in labels, labels
PY
BOTH=$(python3 - <<'PY'
import json, urllib.parse
print(urllib.parse.quote(json.dumps({"vehicle_type":"pickup","engine_wash": True})))
PY
)
curl -sf "$BASE/api/v1/public/tenants/phase6-full/availability?serviceId=$FSERVICE&date=$DATE&resourceId=$FRES&attributes=$BOTH" > "$WORKDIR/avf2.json"
test "$(json_field "$WORKDIR/avf2.json" durationMinutes)" = "80"

echo "--- 10.4 restaurant seats ---"
RESTO=$(setup_shop phase6-resto restaurante basico phase6-resto@example.com 04)
week_hours phase6-resto
RSERVICE=$(docker compose exec -T postgres psql -U turnoflow -d turnoflow -tA -c "select id from services where tenant_id = '$RESTO' limit 1;" | tr -d '\r')
RRES=$(docker compose exec -T postgres psql -U turnoflow -d turnoflow -tA -c "select id from resources where tenant_id = '$RESTO' limit 1;" | tr -d '\r')
P5=$(python3 - <<'PY'
import json, urllib.parse
print(urllib.parse.quote(json.dumps({"party_size":5})))
PY
)
P4=$(python3 - <<'PY'
import json, urllib.parse
print(urllib.parse.quote(json.dumps({"party_size":4})))
PY
)
curl -sf "$BASE/api/v1/public/tenants/phase6-resto/availability?serviceId=$RSERVICE&date=$DATE&resourceId=$RRES&attributes=$P5" > "$WORKDIR/avr5.json"
python3 - "$WORKDIR/avr5.json" <<'PY'
import json, sys
assert json.load(open(sys.argv[1], encoding="utf-8"))["slots"] == []
PY
curl -sf "$BASE/api/v1/public/tenants/phase6-resto/availability?serviceId=$RSERVICE&date=$DATE&resourceId=$RRES&attributes=$P4" > "$WORKDIR/avr4.json"
python3 - "$WORKDIR/avr4.json" <<'PY'
import json, sys
assert len(json.load(open(sys.argv[1], encoding="utf-8"))["slots"]) > 0
PY
START_1200=$(utc_at 12:00)
curl -sf -H "content-type: application/json" -H "origin: $ORIGIN" -H "Idempotency-Key: phase6-resto-1" \
  -d "{\"serviceId\":\"$RSERVICE\",\"resourceId\":\"$RRES\",\"attributes\":{\"party_size\":4},\"start\":\"$START_1200\",\"customerName\":\"Mesa\",\"customerPhone\":\"+5491155552001\"}" \
  "$BASE/api/v1/public/tenants/phase6-resto/appointments" >/dev/null
taken=$(curl -s -o "$WORKDIR/resto2.json" -w "%{http_code}" -H "content-type: application/json" -H "origin: $ORIGIN" -H "Idempotency-Key: phase6-resto-2" \
  -d "{\"serviceId\":\"$RSERVICE\",\"resourceId\":\"$RRES\",\"attributes\":{\"party_size\":4},\"start\":\"$START_1200\",\"customerName\":\"Otra\",\"customerPhone\":\"+5491155552002\"}" \
  "$BASE/api/v1/public/tenants/phase6-resto/appointments")
test "$taken" = "409"

echo "--- 10.5 capacity 3 ---"
CAP=$(setup_shop phase6-cap laboratorio plus phase6-cap@example.com 05)
week_hours phase6-cap
CSERVICE=$(docker compose exec -T postgres psql -U turnoflow -d turnoflow -tA -c "select id from services where tenant_id = '$CAP' limit 1;" | tr -d '\r')
CRES=$(docker compose exec -T postgres psql -U turnoflow -d turnoflow -tA -c "select id from resources where tenant_id = '$CAP' limit 1;" | tr -d '\r')
curl -sf -b "$WORKDIR/phase6-cap.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -X PATCH -d '{"capacity":3}' "$BASE/api/v1/admin/resources/$CRES" >/dev/null
i=1
while [ "$i" -le 3 ]; do
  curl -sf -H "content-type: application/json" -H "origin: $ORIGIN" -H "Idempotency-Key: phase6-cap-$i" \
    -d "{\"serviceId\":\"$CSERVICE\",\"resourceId\":\"$CRES\",\"start\":\"$START_1200\",\"customerName\":\"Lab$i\",\"customerPhone\":\"+549115555300$i\"}" \
    "$BASE/api/v1/public/tenants/phase6-cap/appointments" >/dev/null
  i=$((i + 1))
done
fourth=$(curl -s -o "$WORKDIR/cap4.json" -w "%{http_code}" -H "content-type: application/json" -H "origin: $ORIGIN" -H "Idempotency-Key: phase6-cap-4" \
  -d "{\"serviceId\":\"$CSERVICE\",\"resourceId\":\"$CRES\",\"start\":\"$START_1200\",\"customerName\":\"Lab4\",\"customerPhone\":\"+5491155553004\"}" \
  "$BASE/api/v1/public/tenants/phase6-cap/appointments")
test "$fourth" = "409"

echo "--- cleanup ---"
for slug in phase6-barber phase6-wash phase6-full phase6-resto phase6-cap; do
  cleanup_slug "$slug"
done
echo phase6_ok
