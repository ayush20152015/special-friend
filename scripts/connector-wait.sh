#!/bin/sh
# Wake-up trigger for the Claude reply session (docs/claude-connector.md).
# Waits, at no LLM cost, until a message is waiting for a reply, then prints "jobs=N" and exits.
# While it runs, the server counts the session as online. Run it from the repo root; it reads the token
# from .claude/connector-token (git-ignored) and never prints it.
API="${SF_API:-https://special-friend-api.onrender.com}"
TOKEN_FILE="${SF_CONNECTOR_TOKEN_FILE:-.claude/connector-token}"
TOKEN=$(tr -d '[:space:]' < "$TOKEN_FILE") || { echo "no token file at $TOKEN_FILE"; exit 2; }
fails=0
while :; do
  body=$(curl -sf --max-time 70 -H "Authorization: Bearer $TOKEN" "$API/connector/wait?seconds=50")
  if [ $? -ne 0 ]; then
    fails=$((fails + 1))
    # Server asleep, deploying or offline: back off, but keep trying. Report after 10 failures in a row.
    [ "$fails" -eq 10 ] && echo "connector unreachable (10 tries); still retrying"
    sleep 10
    continue
  fi
  fails=0
  n=$(printf '%s' "$body" | sed -n 's/.*"pending":\([0-9]*\).*/\1/p')
  if [ "${n:-0}" -gt 0 ]; then
    echo "jobs=$n"
    exit 0
  fi
done
