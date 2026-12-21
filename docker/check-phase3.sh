#!/bin/sh
set -eu
cd /home/ryzenpc/projects/TurnoFlow

BASE=$(grep '^APP_BASE_URL=' .env | cut -d= -f2- | tr -d '\r')
ORIGIN="$BASE"
STAFF_EMAIL="phase3-staff@example.com"
ADMIN_EMAIL="phase3-admin@example.com"
PASSWORD="phase3-password"
TENANT_ID="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1"
RULE_ID="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1"
WORKDIR="/tmp/turnoflow-phase3"
mkdir -p "$WORKDIR"

json_field() {
  python3 - "$1" "$2" <<'PY'
import json, sys
data = json.load(open(sys.argv[1], encoding="utf-8"))
cur = data
for key in sys.argv[2].split("."):
    cur = cur[key]
print("true" if cur is True else "false" if cur is False else cur)
PY
}

echo "--- health ---"
curl -sf "$BASE/api/v1/health" | grep -q '"ok":true'

echo "--- seed ---"
HASH=$(docker compose exec -T -e PHASE3_PASSWORD="$PASSWORD" -w /app/apps/web web \
  node --input-type=module -e 'import { hashPassword } from "@turnoflow/db"; process.stdout.write(await hashPassword(process.env.PHASE3_PASSWORD ?? ""))')
python3 - "$HASH" "$STAFF_EMAIL" "$ADMIN_EMAIL" "$TENANT_ID" "$RULE_ID" <<'PY' > "$WORKDIR/seed.sql"
import sys
hash_, staff, admin, tenant, rule = sys.argv[1:]
def q(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"
print(f"""
DELETE FROM notification_rules WHERE tenant_id = {q(tenant)};
DELETE FROM memberships WHERE tenant_id = {q(tenant)};
DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email IN ({q(staff)}, {q(admin)}));
DELETE FROM users WHERE email IN ({q(staff)}, {q(admin)});
DELETE FROM tenants WHERE id = {q(tenant)};

INSERT INTO tenants (id, slug, name, vertical, phone_e164, status, onboarding_source)
VALUES ({q(tenant)}, 'phase3-shop', 'Phase 3 Shop', 'barberia', '+5491111111199', 'active', 'assisted');

INSERT INTO users (id, email, password_hash, name)
VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2', {q(admin)}, {q(hash_)}, 'Admin Phase3'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3', {q(staff)}, {q(hash_)}, 'Staff Phase3');

INSERT INTO memberships (tenant_id, user_id, role, status)
VALUES
  ({q(tenant)}, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2', 'admin', 'active'),
  ({q(tenant)}, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3', 'staff', 'active');

INSERT INTO notification_rules (id, tenant_id, kind, offset_minutes, enabled)
VALUES ({q(rule)}, {q(tenant)}, 'confirmation', 0, true);
""")
PY
docker compose exec -T postgres psql -U turnoflow -d turnoflow -v ON_ERROR_STOP=1 < "$WORKDIR/seed.sql"

echo "--- login identical errors ---"
code_missing=$(curl -s -o "$WORKDIR/missing.json" -w "%{http_code}" \
  -H "content-type: application/json" \
  -d '{"email":"nobody-phase3@example.com","password":"wrong-password","portal":"admin"}' \
  "$BASE/api/v1/auth/login")
code_bad=$(curl -s -o "$WORKDIR/bad.json" -w "%{http_code}" \
  -H "content-type: application/json" \
  -d "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"wrong-password\",\"portal\":\"admin\"}" \
  "$BASE/api/v1/auth/login")
code_portal=$(curl -s -o "$WORKDIR/portal.json" -w "%{http_code}" \
  -H "content-type: application/json" \
  -d "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$PASSWORD\",\"portal\":\"platform\"}" \
  "$BASE/api/v1/auth/login")
test "$code_missing" = "401"
test "$code_bad" = "401"
test "$code_portal" = "401"
cmp -s "$WORKDIR/missing.json" "$WORKDIR/bad.json"
cmp -s "$WORKDIR/missing.json" "$WORKDIR/portal.json"
grep -q "Email o contraseña incorrectos." "$WORKDIR/missing.json"

echo "--- staff patch forbidden ---"
curl -s -c "$WORKDIR/staff.jar" \
  -H "content-type: application/json" \
  -d "{\"email\":\"$STAFF_EMAIL\",\"password\":\"$PASSWORD\",\"portal\":\"admin\"}" \
  "$BASE/api/v1/auth/login" > "$WORKDIR/staff-login.json"
grep -q '"role":"staff"' "$WORKDIR/staff-login.json"
staff_code=$(curl -s -o "$WORKDIR/staff-patch.json" -w "%{http_code}" \
  -b "$WORKDIR/staff.jar" \
  -H "content-type: application/json" \
  -H "origin: $ORIGIN" \
  -X PATCH \
  -d '{"enabled":false}' \
  "$BASE/api/v1/admin/notification-rules/$RULE_ID")
test "$staff_code" = "403"
grep -q '"code":"FORBIDDEN"' "$WORKDIR/staff-patch.json"

echo "--- admin patch allowed ---"
curl -s -c "$WORKDIR/admin.jar" \
  -H "content-type: application/json" \
  -d "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$PASSWORD\",\"portal\":\"admin\"}" \
  "$BASE/api/v1/auth/login" > "$WORKDIR/admin-login.json"
admin_code=$(curl -s -o "$WORKDIR/admin-patch.json" -w "%{http_code}" \
  -b "$WORKDIR/admin.jar" \
  -H "content-type: application/json" \
  -H "origin: $ORIGIN" \
  -X PATCH \
  -d '{"enabled":false}' \
  "$BASE/api/v1/admin/notification-rules/$RULE_ID")
test "$admin_code" = "200"

echo "--- me and logout ---"
curl -sf -b "$WORKDIR/admin.jar" "$BASE/api/v1/auth/me" | grep -q "$ADMIN_EMAIL"
curl -s -b "$WORKDIR/admin.jar" -c "$WORKDIR/admin.jar" \
  -H "origin: $ORIGIN" \
  -X POST \
  "$BASE/api/v1/auth/logout" | grep -q '"ok":true'
me_code=$(curl -s -o /dev/null -w "%{http_code}" -b "$WORKDIR/admin.jar" "$BASE/api/v1/auth/me")
test "$me_code" = "401"

echo "--- bootstrap flag ---"
BOOT_EMAIL=$(grep '^PLATFORM_BOOTSTRAP_EMAIL=' .env | cut -d= -f2- | tr -d '\r')
BOOT_PASS=$(grep '^PLATFORM_BOOTSTRAP_PASSWORD=' .env | cut -d= -f2- | tr -d '\r')
curl -s -c "$WORKDIR/platform.jar" \
  -H "content-type: application/json" \
  -d "{\"email\":\"$BOOT_EMAIL\",\"password\":\"$BOOT_PASS\",\"portal\":\"platform\"}" \
  "$BASE/api/v1/auth/login" > "$WORKDIR/platform-login.json"
must_change=$(json_field "$WORKDIR/platform-login.json" "mustChangePassword")
test "$must_change" = "true"

echo "--- change password ---"
NEW_PASS="phase3-changed-pw"
curl -sf -b "$WORKDIR/platform.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -d "{\"currentPassword\":\"$BOOT_PASS\",\"newPassword\":\"$NEW_PASS\"}" \
  "$BASE/api/v1/auth/change-password" | grep -q '"ok":true'
curl -sf -c "$WORKDIR/platform2.jar" -H "content-type: application/json" \
  -d "{\"email\":\"$BOOT_EMAIL\",\"password\":\"$NEW_PASS\",\"portal\":\"platform\"}" \
  "$BASE/api/v1/auth/login" | grep -q '"mustChangePassword":false'
curl -sf -b "$WORKDIR/platform2.jar" -H "content-type: application/json" -H "origin: $ORIGIN" \
  -d "{\"currentPassword\":\"$NEW_PASS\",\"newPassword\":\"$BOOT_PASS\"}" \
  "$BASE/api/v1/auth/change-password" | grep -q '"ok":true'

echo "--- pool context ---"
docker compose exec -T -w /app web node packages/db/dist/check-context.js | grep -q pool_context_ok

echo "--- cleanup ---"
docker compose exec -T postgres psql -U turnoflow -d turnoflow -v ON_ERROR_STOP=1 <<SQL
DELETE FROM notification_rules WHERE tenant_id = '$TENANT_ID';
DELETE FROM memberships WHERE tenant_id = '$TENANT_ID';
DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email IN ('$STAFF_EMAIL', '$ADMIN_EMAIL'));
DELETE FROM users WHERE email IN ('$STAFF_EMAIL', '$ADMIN_EMAIL');
DELETE FROM tenants WHERE id = '$TENANT_ID';
SQL

echo phase3_ok
