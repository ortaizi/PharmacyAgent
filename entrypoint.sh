#!/bin/sh
set -eu

# If no Claude key is set, try to load it from /app/api-key.txt (copied into the image).
if [ -z "${CLAUDE_API_KEY:-}" ] && [ -z "${ANTHROPIC_API_KEY:-}" ]; then
  if [ -f /app/api-key.txt ]; then
    # Strip possible Windows CRLF.
    CLAUDE_API_KEY="$(tr -d '\r\n' < /app/api-key.txt)"
    export CLAUDE_API_KEY
  fi
fi

exec uvicorn app.main:app --host 0.0.0.0 --port 8000


