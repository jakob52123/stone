#!/bin/sh
set -eu
base=$(cd "$(dirname "$0")" && pwd -P)
exec /usr/bin/python3 -Es "$base/actions.py" dispatch "$@"
