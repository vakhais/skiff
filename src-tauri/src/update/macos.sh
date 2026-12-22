set -eu
dir=$SKIFF_UPDATE_DIR
dest=$SKIFF_UPDATE_DEST
mark=$SKIFF_UPDATE_MARK
bin="$dest/Contents/MacOS"
clean() {
    case "$dir" in "$(dirname "$dest")"/.skiff-update-*) rm -rf -- "$dir" || true;; esac
}
relaunch() {
    unset SKIFF_UPDATE_ACK
    export SKIFF_UPDATE_RESULT="$1"
    exec "$bin/Skiff" </dev/null
}
# The parent watchdog is not a daemon and ends on its own.
daemons() {
    ps -axww -o pid=,args= | while read -r pid args; do
        case "$args" in
            "$bin/skiffd --watch-parent "*) ;;
            "$bin/skiffd"|"$bin/skiffd "*) echo "$pid";;
        esac
    done
}
stopped() {
    for i in $(seq 1 50); do
        if [ -z "$(daemons)" ]; then return 0; fi
        sleep 0.2
    done
    return 1
}
for i in $(seq 1 150); do
    if ! kill -0 "$SKIFF_UPDATE_PID" 2>/dev/null; then break; fi
    sleep 0.2
done
if kill -0 "$SKIFF_UPDATE_PID" 2>/dev/null; then clean; exit 1; fi
if ! stopped; then clean; relaunch install_locked; fi
# Never move the installed app out of place. If the volume cannot swap,
# leave the installation intact rather than falling back to two renames.
if ! mv "$dir/Skiff.app" "$dir/previous.app"; then
    clean
    relaunch rolled_back
fi
if ! "$bin/Skiff" --skiff-exchange-bundle; then
    # The helper itself may have been killed after a successful exchange.
    # Keep both copies when its exit code cannot tell us which is installed.
    relaunch install_locked
fi
restore() {
    "$dir/previous.app/Contents/MacOS/Skiff" --skiff-exchange-bundle || exit 1
    clean
    relaunch rolled_back
}
"$bin/Skiff" &
child=$!
for i in $(seq 1 150); do
    if [ -f "$mark" ] && [ "$(cat "$mark")" = "$SKIFF_UPDATE_VERSION" ]; then
        rm -f "$mark"
        clean
        exit 0
    fi
    if ! kill -0 "$child" 2>/dev/null; then
        # The new app may have left its daemon running before it failed.
        for pid in $(daemons); do kill "$pid" 2>/dev/null || true; done
        if ! stopped; then
            for pid in $(daemons); do kill -9 "$pid" 2>/dev/null || true; done
        fi
        restore
    fi
    sleep 0.2
done
exit 2
