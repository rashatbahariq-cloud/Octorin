#!/bin/bash
# Paste this whole script into the "User data" / "Cloud config" box when creating a new Ubuntu 24.04 server.
# The server then installs TBOO ERP by itself. Fill the 3 values below first.
export HOME=/root
GH_TOKEN="PASTE_GITHUB_TOKEN_HERE"          # fine-grained token: only repo Octorin, Contents = read-only
export ADMIN_EMAIL="owner@example.com"      # the login email you want
export ADMIN_PASSWORD="ChangeMe#Strong2026" # the password you want (12+ chars)

exec > /var/log/tboo-install.log 2>&1
apt-get update -y && apt-get install -y git curl openssl
git clone -b claude/serene-dijkstra-89nt1p "https://x-access-token:${GH_TOKEN}@github.com/rashatbahariq-cloud/Octorin.git" /opt/Octorin
cd /opt/Octorin
git remote set-url origin https://github.com/rashatbahariq-cloud/Octorin.git   # do not keep the token on disk
./deploy/install.sh
