#!/usr/bin/env bash
# File: deploy/setup-server.sh
# Purpose: One-time preparation of a fresh Ubuntu 24.04 server (Step 45): Docker Engine + Compose from Docker's own repository, the firewall
#          (SSH, 80, 443 only), the folder /opt/iprotek, and two read-only GitHub deploy keys (one per private repo) with an SSH config.
# Use:     sudo bash setup-server.sh <linux user that will deploy>      e.g. sudo bash setup-server.sh deploy
set -euo pipefail

DEPLOY_USER="${1:?Give the Linux user that will run the deploy scripts}"
[ "$(id -u)" -eq 0 ] || { echo "Run with sudo." >&2; exit 1; }
id "$DEPLOY_USER" > /dev/null 2>&1 || { echo "User $DEPLOY_USER does not exist (adduser $DEPLOY_USER first)." >&2; exit 1; }

# ---------- Docker Engine + Compose plugin (docs.docker.com/engine/install/ubuntu) ----------
if ! command -v docker > /dev/null; then
    apt-get update
    apt-get install -y ca-certificates curl openssl git
    install -m 0755 -d /etc/apt/keyrings
    curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
    chmod a+r /etc/apt/keyrings/docker.asc
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list
    apt-get update
    apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
systemctl enable --now docker
usermod -aG docker "$DEPLOY_USER"

# ---------- Firewall: SSH (or you lock yourself out), HTTP, HTTPS (+ HTTP/3) ----------
apt-get install -y ufw
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw --force enable
# Note: ports Docker publishes skip ufw rules — that's why only Caddy publishes ports in docker-compose.prod.yml

# ---------- Folder ----------
install -d -o "$DEPLOY_USER" -g "$DEPLOY_USER" /opt/iprotek

# ---------- Read-only deploy keys: one per repo (GitHub refuses the same key on two repos) ----------
HOME_DIR="$(getent passwd "$DEPLOY_USER" | cut -d: -f6)"
install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$HOME_DIR/.ssh"
for repo in api web; do
    KEY="$HOME_DIR/.ssh/iprotek_${repo}_deploy"
    [ -f "$KEY" ] || sudo -u "$DEPLOY_USER" ssh-keygen -q -t ed25519 -N "" -C "iprotek-demo-$repo" -f "$KEY"
done
CONFIG="$HOME_DIR/.ssh/config"
if ! grep -q "github-iprotek-api" "$CONFIG" 2>/dev/null; then
    cat >> "$CONFIG" <<EOF
# iProtek demo: one alias per repo, each with its own read-only deploy key
Host github-iprotek-api
    HostName github.com
    User git
    IdentityFile ~/.ssh/iprotek_api_deploy
    IdentitiesOnly yes
Host github-iprotek-web
    HostName github.com
    User git
    IdentityFile ~/.ssh/iprotek_web_deploy
    IdentitiesOnly yes
EOF
    chown "$DEPLOY_USER:$DEPLOY_USER" "$CONFIG"
    chmod 600 "$CONFIG"
fi
sudo -u "$DEPLOY_USER" sh -c 'ssh-keyscan -t ed25519 github.com >> ~/.ssh/known_hosts 2>/dev/null'

# ---------- What to do next ----------
echo
echo "Server ready. Add these as READ-ONLY deploy keys (GitHub → repo → Settings → Deploy keys, 'Allow write access' OFF):"
echo "  iprotek-platform-api: $(cat "$HOME_DIR/.ssh/iprotek_api_deploy.pub")"
echo "  iprotek-platform:     $(cat "$HOME_DIR/.ssh/iprotek_web_deploy.pub")"
echo "Then log out and in again as $DEPLOY_USER (docker group) and follow docs/deploy.md → First deploy."
