# Shared by install.sh and uninstall.sh. Do not guess a user's old service label.
agents="$HOME/Library/LaunchAgents"
label=com.autopub.feishu-bridge

stop_service() {
    service="gui/$(id -u)/$1"
    if launchctl print "$service" >/dev/null 2>&1; then
        launchctl bootout "$service" || return 1
    fi
    wait_bridge_lock || return 1
    rm -f "$agents/$1.plist"
}

legacy_plists() {
    # Match the old bridge's executable and dedicated log, not unrelated Feishu agents.
    for plist in "$agents"/com.*-feishu.plist; do
        [ -f "$plist" ] || continue
        old=${plist##*/}
        old=${old%.plist}
        [ "$(/usr/libexec/PlistBuddy -c 'Print :Label' "$plist")" = "$old" ] || continue
        [ "$(/usr/libexec/PlistBuddy -c 'Print :StandardOutPath' "$plist")" = "$HOME/.autopub/bridge/logs/launchd.out.log" ] || continue
        case $(/usr/libexec/PlistBuddy -c 'Print :ProgramArguments:1' "$plist") in
            */bridge.py) printf '%s\n' "$old" ;;
        esac
    done
}

wait_bridge_lock() {
    /usr/bin/python3 - <<'PY'
import fcntl, time
from pathlib import Path
path = Path.home() / '.autopub/bridge/.bridge.lock'
if path.exists():
    with path.open('a') as lock:
        deadline = time.monotonic() + 35
        while True:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break  # closing the descriptor releases the lock
            except BlockingIOError:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise SystemExit('旧桥接 35 秒后仍未释放锁，保留 plist，请重跑 install.sh')
                time.sleep(min(0.5, remaining))
PY
}

stop_bridges() {
    legacy_plists | while IFS= read -r old; do
        stop_service "$old" || exit 1
    done
    stop_service "$label"
}
