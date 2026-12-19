#!/usr/bin/env bash
# File: deploy/gen-secrets.sh
# Purpose: Writes deploy/.env.prod from .env.prod.example with fresh random secrets (Step 45): database password, JWT secret, INTEGRATIONS_KEY,
#          VAPID key pair, and the two basic-auth logins (site + Mailpit). The plain passwords go to deploy/credentials.txt (only you can read it).
# Use:     ./gen-secrets.sh --domain demo.iprotek.qa --mail-domain mail-demo.iprotek.qa --email it@iprotek.qa
#          ./gen-secrets.sh --local            (localhost:8443, Caddy's own certificate — the local test)
#          --force overwrites an existing .env.prod (all secrets change: everybody logs in again, stored company keys must be re-entered)
# Needs:   docker and openssl.
source "$(dirname "$0")/lib.sh"

# ---------- Arguments ----------
DOMAIN="" MAIL="" EMAIL="" LOCAL=0 FORCE=0
while [ $# -gt 0 ]; do
    case "$1" in
        --domain) DOMAIN="$2"; shift 2 ;;
        --mail-domain) MAIL="$2"; shift 2 ;;
        --email) EMAIL="$2"; shift 2 ;;
        --local) LOCAL=1; shift ;;
        --force) FORCE=1; shift ;;
        *) echo "Unknown option: $1" >&2; exit 1 ;;
    esac
done
if [ -f "$ENV_FILE" ] && [ "$FORCE" -ne 1 ]; then
    echo "deploy/$ENV_FILE already exists — keeping it. Use --force to make new secrets." >&2
    exit 1
fi
if [ "$LOCAL" -ne 1 ] && { [ -z "$DOMAIN" ] || [ -z "$MAIL" ] || [ -z "$EMAIL" ]; }; then
    echo "Give --domain, --mail-domain and --email (or --local)." >&2
    exit 1
fi

# ---------- Random values ----------
NODE_IMAGE="node:24.12.0-alpine3.22"
CADDY_IMAGE="caddy:2.10.2-alpine"
rand_hex() { openssl rand -hex "$1"; }
# bcrypt hash made by Caddy itself, base64 so no "$" reaches docker compose
caddy_hash() { docker run --rm "$CADDY_IMAGE" caddy hash-password --plaintext "$1" | tr -d '\r\n' | base64 | tr -d '\n'; }

DB_PASSWORD="$(rand_hex 24)"
JWT="$(openssl rand -base64 48 | tr -d '\n')"
INTEGRATIONS="$(openssl rand -base64 32 | tr -d '\n')"
SITE_PASSWORD="$(rand_hex 9)"
MAIL_PASSWORD="$(rand_hex 9)"
echo "Making the VAPID key pair and the password hashes (pulls two small Docker images the first time)…"
# VAPID = a P-256 key pair: public key = the uncompressed point, private key = d (both base64url), the format web-push expects
read -r VAPID_PUBLIC VAPID_PRIVATE < <(docker run --rm "$NODE_IMAGE" node -e '
const { generateKeyPairSync } = require("crypto");
const jwk = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" });
const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]).toString("base64url");
console.log(pub + " " + jwk.d);' | tr -d '\r')
SITE_HASH="$(caddy_hash "$SITE_PASSWORD")"
MAIL_HASH="$(caddy_hash "$MAIL_PASSWORD")"

# ---------- Addresses ----------
if [ "$LOCAL" -eq 1 ]; then
    DOMAIN="localhost" MAIL="mail.localhost" TLS="internal" HTTP=8080 HTTPS=8443 HSTS="max-age=0" URL="https://localhost:8443"
else
    TLS="$EMAIL" HTTP=80 HTTPS=443 HSTS="max-age=31536000" URL="https://$DOMAIN"
fi

# ---------- Write .env.prod: the example with these values filled in ----------
umask 077
VALUES="APP_DOMAIN=$DOMAIN
MAIL_DOMAIN=$MAIL
PUBLIC_URL=$URL
HTTP_PORT=$HTTP
HTTPS_PORT=$HTTPS
TLS_ISSUER=$TLS
HSTS=$HSTS
DEMO_AUTH_HASH=$SITE_HASH
MAIL_AUTH_HASH=$MAIL_HASH
POSTGRES_PASSWORD=$DB_PASSWORD
JWT_SECRET=$JWT
INTEGRATIONS_KEY=$INTEGRATIONS
VAPID_PUBLIC_KEY=$VAPID_PUBLIC
VAPID_PRIVATE_KEY=$VAPID_PRIVATE" \
awk 'BEGIN { n = split(ENVIRON["VALUES"], lines, "\n"); for (i = 1; i <= n; i++) { k = substr(lines[i], 1, index(lines[i], "=") - 1); v[k] = lines[i] } }
     /^[A-Z_]+=/ { k = substr($0, 1, index($0, "=") - 1); if (k in v) { print v[k]; next } }
     { print }' .env.prod.example | sed '1,2s/^# Purpose: .*/# Purpose: Settings of THIS demo server, made by gen-secrets.sh. Secret — never commit or share./' > "$ENV_FILE"

SITE_USER="$(env_get DEMO_AUTH_USER)"
MAIL_USER="$(env_get MAIL_AUTH_USER)"
cat > credentials.txt <<EOF
iProtek demo — logins made by gen-secrets.sh on $(date -u +%Y-%m-%d). Keep this file private; delete it once the passwords are in your password manager.

Demo site ($URL) — basic auth (DEMO_BASIC_AUTH=on). Share ONLY with management:
  user: $SITE_USER
  password: $SITE_PASSWORD

Mailpit (https://$MAIL$([ "$LOCAL" -eq 1 ] && echo ":$HTTPS")) — every email the demo sends:
  user: $MAIL_USER
  password: $MAIL_PASSWORD
EOF
chmod 600 "$ENV_FILE" credentials.txt
echo "Done: deploy/$ENV_FILE and deploy/credentials.txt (passwords). Next: ./deploy.sh"
