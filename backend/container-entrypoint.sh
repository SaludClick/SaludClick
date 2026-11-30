#!/bin/sh
set -eu

mkdir -p "${CLAMAV_DB_DIR:-/tmp/clamav}"
mkdir -p "${PRIVATE_UPLOADS_DIR:-/var/data/saludclick}"
chown -R node:node "${CLAMAV_DB_DIR:-/tmp/clamav}" "${PRIVATE_UPLOADS_DIR:-/var/data/saludclick}"
chmod 0700 "${PRIVATE_UPLOADS_DIR:-/var/data/saludclick}"
freshclam_config=/tmp/saludclick-freshclam.conf
umask 077
printf 'DatabaseMirror database.clamav.net\nDatabaseDirectory %s\nDatabaseOwner node\n' "${CLAMAV_DB_DIR:-/tmp/clamav}" > "$freshclam_config"
chown node:node "$freshclam_config"
gosu node freshclam --config-file="$freshclam_config" --datadir="${CLAMAV_DB_DIR:-/tmp/clamav}" --daemon --checks=6 &
exec gosu node node server.js
