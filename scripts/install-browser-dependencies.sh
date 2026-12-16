#!/usr/bin/env bash
# Chromium runtime libraries only. The verifier installs the browser revision
# required by the governed worktree, as its unprivileged worker user.
# Package names follow Playwright's Debian 12/13 Chromium native dependencies;
# Debian 13 renamed the time64 libraries, on both arm64 and amd64.
set -euo pipefail
apt-get update
suffix=''
if apt-cache show libasound2t64 >/dev/null 2>&1; then suffix=t64; fi
apt-get install -y --no-install-recommends \
  "libasound2$suffix" "libatk-bridge2.0-0$suffix" "libatk1.0-0$suffix" \
  "libatspi2.0-0$suffix" libcairo2 "libcups2$suffix" libdbus-1-3 libdrm2 libgbm1 \
  "libglib2.0-0$suffix" libnspr4 libnss3 libpango-1.0-0 libx11-6 libxcb1 \
  libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2 \
  libfontconfig1 libfreetype6 fonts-liberation fonts-noto-color-emoji
rm -rf /var/lib/apt/lists/*
