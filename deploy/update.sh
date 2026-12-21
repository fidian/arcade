#!/usr/bin/env bash
# Pull the latest code on the server and restart the arcade.
# Run on the Raspberry Pi as the user that owns /opt/arcade:  /opt/arcade/deploy/update.sh
set -euo pipefail
cd /opt/arcade

# A restart closes every group, so don't restart while anyone is playing.
# The server logs "(N running)" whenever a group opens or closes; read the newest one
# since the service last started. FORCE=1 deploys anyway.
since=$(systemctl show arcade -p ActiveEnterTimestamp --value)
running=$(sudo journalctl -u arcade --since "$since" --no-pager -o cat 2>/dev/null | { grep -o '([0-9]* running)' || true; } | tail -1 | tr -dc '0-9')
if [ "${running:-0}" -gt 0 ] && [ "${FORCE:-0}" != 1 ]; then
    echo "Not deploying: $running group(s) open right now. Try again later, or run with FORCE=1." >&2
    exit 1
fi

git pull --ff-only
/usr/local/bin/bun install --frozen-lockfile --production
sudo systemctl restart arcade
sleep 2
systemctl --no-pager --lines=5 status arcade
