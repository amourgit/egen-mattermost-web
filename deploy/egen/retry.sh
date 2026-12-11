#!/bin/sh
# retry <attempts> <command...>
# A network reset must not throw away a ten-minute build. The package caches (npm, Go modules) are BuildKit
# cache mounts, so every new attempt resumes where the previous one stopped instead of starting over.
set -u
attempts="$1"
shift
n=1
until "$@"; do
  if [ "$n" -ge "$attempts" ]; then
    echo "retry: giving up after $n attempts: $*" >&2
    exit 1
  fi
  echo "retry: attempt $n failed, trying again in $((n * 20))s: $*" >&2
  sleep $((n * 20))
  n=$((n + 1))
done
