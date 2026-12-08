#!/usr/bin/env bash
# Prints the path of each page-words file of one document, in page order, from the local dev storage.
# WF_SCHEMA=<workspace schema> bash scripts/words-files.sh <document-id>
set -euo pipefail
ID="${1:?document id}"
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT="${WF_STORAGE:-$HERE/../../../twenty-server/.local-storage}"
SCHEMA="${WF_SCHEMA:?set WF_SCHEMA to the workspace schema name}"
DB="${WF_DB_URL:-postgresql://postgres:postgres@localhost:5434/default}"
${PSQL:-psql} "$DB" -tAc "select e->>'fileId' from $SCHEMA.\"_extractedDocument\", jsonb_array_elements(\"pageWords\") e where id='$ID' order by e->>'label'" |
  while read -r FILE; do find "$ROOT" -name "$FILE.json" -not -path '*/.pending/*' | head -1; done
