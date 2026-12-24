#!/bin/sh
# Writes a compressed database dump and keeps the newest 14. Run daily from cron, and copy the files off this server.
set -eu
cd "$(dirname "$0")"
mkdir -p backups
file="backups/remotemorrow-$(date -u +%Y%m%d-%H%M%S).dump"
docker compose exec -T db pg_dump -U remotemorrow -Fc remotemorrow > "$file.part"
mv "$file.part" "$file"
ls -1t backups/*.dump | tail -n +15 | xargs -r rm --
echo "$file"
