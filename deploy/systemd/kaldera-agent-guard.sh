#!/bin/sh
# Runs before every start of the station agent (ExecStartPre), as the agent's user.
# 1. Makes sure DATA_DIR/current names a build: the package-installed one until the agent installs an update.
# 2. While a new build is on trial, counts starts and restores the previous build after too many. This catches a
#    build that fails before its own code can count its attempts (a wrong-architecture binary, a crash at start).
#    The agent reads guard-rolled-back and reports the rollback.
set -eu

state=${DATA_DIR:-/var/lib/kaldera/agent}
boot=${AGENT_BOOTSTRAP:-/usr/local/bin/kaldera-agent}
limit=5

if [ ! -e "$state/current" ]; then
	ln -sfn "$boot" "$state/current"
fi

if [ -f "$state/trial" ]; then
	n=$(cat "$state/trial.starts" 2>/dev/null || true)
	case $n in '' | *[!0-9]*) n=0 ;; esac
	n=$((n + 1))
	echo "$n" >"$state/trial.starts"
	if [ "$n" -gt "$limit" ]; then
		from=$(sed -n 1p "$state/trial")
		[ -n "$from" ] && [ -x "$from" ] || from=$boot
		ln -sfn "$from" "$state/current"
		echo "$n" >"$state/guard-rolled-back"
		rm -f "$state/trial" "$state/trial.starts"
		echo "agent guard: the new build failed $n starts; restored $from" >&2
	fi
fi
