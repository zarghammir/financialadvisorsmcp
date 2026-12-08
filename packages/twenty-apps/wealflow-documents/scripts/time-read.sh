#!/usr/bin/env bash
# Times a document read, end to end, on the running local stack, and prints one JSON line.
# It uploads one file and creates its document (scripts/upload-test-file.ts), then polls the database for the
# pages read and the status until the read ends. Made-up or test files only: the name is a label.
# Run from the app after `set -a; . ./.env.local; set +a`:
#   bash scripts/time-read.sh <path-to-pdf> "<label>.pdf" [maxSeconds]
# Needs TWENTY_API_URL, TWENTY_API_KEY, psql, and the dev database at localhost:5434.
set -euo pipefail
PDF="${1:?path to a pdf}"
LABEL="${2:?label}"
MAX="${3:-900}"
DB="${WF_DB_URL:-postgresql://postgres:postgres@localhost:5434/default}"
SCHEMA="${WF_SCHEMA:?set WF_SCHEMA to the workspace schema name}"
PSQL="${PSQL:-psql}"

START=$(date +%s)
ID=$(node "$(dirname "$0")/upload-test-file.ts" "$PDF" "$LABEL" | tail -1)
echo "created $ID" >&2

FIRST_PAGE=""; LAST=""
while :; do
  NOW=$(date +%s); T=$((NOW-START))
  ROW=$($PSQL "$DB" -tAF'|' -c "select status, coalesce(\"pageCount\",0), jsonb_array_length(coalesce(\"pageWords\",'[]'::jsonb)), coalesce(\"readingRuns\",0), \"pagesReadAt\" is not null from $SCHEMA.\"_extractedDocument\" where id='$ID'")
  IFS='|' read -r STATUS PAGES WORDS RUNS READ_DONE <<<"$ROW"
  [ -z "$FIRST_PAGE" ] && [ "${WORDS:-0}" -ge 1 ] && FIRST_PAGE=$T
  [ "$ROW" != "$LAST" ] && echo "t=${T}s status=$STATUS pages=$PAGES words=$WORDS runs=$RUNS" >&2
  LAST="$ROW"
  if [ "$READ_DONE" = "t" ] && [ -z "${PAGES_READ_AT:-}" ]; then PAGES_READ_AT=$T; fi
  case "$STATUS" in READY|FAILED|WAITING_FOR_BUDGET|NEEDS_REVIEW) break;; esac
  [ "$T" -ge "$MAX" ] && break
  sleep 3
done
printf '{"document":"%s","status":"%s","pages":%s,"pagesRead":%s,"firstPageSeconds":%s,"pagesReadSeconds":%s,"totalSeconds":%s,"runs":%s}\n' \
  "$ID" "$STATUS" "${PAGES:-0}" "${WORDS:-0}" "${FIRST_PAGE:-null}" "${PAGES_READ_AT:-null}" "$T" "${RUNS:-0}"
