#!/bin/sh
set -eu
base=$(cd "$(dirname "$0")" && pwd -P)
. "$base/services.sh"
stop_bridges
