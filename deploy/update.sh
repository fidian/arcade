#!/usr/bin/env bash
# Pull the latest code on the server and restart the arcade.
# Run on the Raspberry Pi as the user that owns /opt/arcade:  /opt/arcade/deploy/update.sh
set -euo pipefail
cd /opt/arcade
git pull --ff-only
/usr/local/bin/bun install --frozen-lockfile --production
sudo systemctl restart arcade
sleep 2
systemctl --no-pager --lines=5 status arcade
