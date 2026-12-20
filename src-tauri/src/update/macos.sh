set -eu
dir=$SKIFF_UPDATE_DIR
dest=$SKIFF_UPDATE_DEST
mark=$SKIFF_UPDATE_MARK
for i in $(seq 1 150); do
    if ! kill -0 "$SKIFF_UPDATE_PID" 2>/dev/null; then break; fi
    sleep 0.2
done
if kill -0 "$SKIFF_UPDATE_PID" 2>/dev/null; then exit 1; fi
mv "$dest" "$dir/previous.app"
restore() {
    mv "$dir/previous.app" "$dest"
    unset SKIFF_UPDATE_ACK
    exec "$dest/Contents/MacOS/Skiff"
}
mv "$dir/Skiff.app" "$dest" || restore
"$dest/Contents/MacOS/Skiff" &
child=$!
for i in $(seq 1 150); do
    if [ -f "$mark" ] && [ "$(cat "$mark")" = "$SKIFF_UPDATE_VERSION" ]; then
        rm -f "$mark"
        case "$dir" in "$(dirname "$dest")"/.skiff-update-*) rm -rf -- "$dir";; esac
        exit 0
    fi
    if ! kill -0 "$child" 2>/dev/null; then
        mv "$dest" "$dir/failed.app"
        restore
    fi
    sleep 0.2
done
exit 2
