#!/bin/sh
# Wake-up trigger for the Claude reply session (docs/claude-connector.md).
# Waits, at no LLM cost, until a message is waiting for a reply, then prints "jobs=N" and exits.
# While it runs, the server counts the session as online. Run it from the repo root; it reads the token
# from .claude/connector-token (git-ignored) and never prints it.
# It rides out network drops, server restarts and laptop sleep by itself. Run it as a background task with no
# time limit: a watcher that must be restarted every 30 minutes dies for good if a restart hits a network drop.
API="${SF_API:-https://special-friend-api.onrender.com}"
TOKEN_FILE="${SF_CONNECTOR_TOKEN_FILE:-.claude/connector-token}"
RETRY_SECONDS="${SF_RETRY_SECONDS:-10}"
TOKEN=$(tr -d '[:space:]' < "$TOKEN_FILE") || { echo "no token file at $TOKEN_FILE"; exit 2; }

# macOS: don't idle-sleep while waiting, on mains power only (closing the lid still sleeps). SF_KEEP_AWAKE=0 turns it off.
if [ "${SF_KEEP_AWAKE:-1}" = 1 ] && command -v caffeinate >/dev/null 2>&1; then
  caffeinate -s -w $$ >/dev/null 2>&1 &
fi

while :; do
  # The body, then the HTTP status on its own last line (000 = no connection).
  res=$(curl -s --connect-timeout 10 --max-time 70 -w '\n%{http_code}' -H "Authorization: Bearer $TOKEN" "$API/connector/wait?seconds=50")
  case "$(printf '%s' "$res" | tail -n 1)" in
    200) ;;
    401) echo "token rejected: $TOKEN_FILE must match CLAUDE_CONNECTOR_TOKEN on Render"; exit 3 ;;
    *) sleep "$RETRY_SECONDS"; continue ;; # offline, asleep or deploying: keep trying
  esac
  n=$(printf '%s' "$res" | sed -n 's/.*"pending":\([0-9]*\).*/\1/p')
  if [ "${n:-0}" -gt 0 ]; then
    echo "jobs=$n"
    exit 0
  fi
done
