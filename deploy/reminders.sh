#!/bin/sh
# The scheduler. One long-lived container that calls ns_run_reminders() on an
# interval, so reminders do not depend on somebody opening a screen.
# The function is idempotent per day, so a restart or a double call never
# produces two reminders for the same invoice.
set -eu
INTERVAL=${REMINDER_INTERVAL_SECONDS:-3600}

echo "reminders: waiting for the schema…"
i=0
until psql -tAc "select 1 from pg_proc where proname='ns_run_reminders'" | grep -q 1; do
  i=$((i + 1))
  if [ "$i" -gt 90 ]; then echo "reminders: ns_run_reminders never appeared" >&2; exit 1; fi
  sleep 2
done

while :; do
  echo "reminders: $(date -Iseconds) $(psql -tAc 'select ns_run_reminders()' 2>&1)"
  sleep "$INTERVAL"
done
