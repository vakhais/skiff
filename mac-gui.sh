#!/bin/sh
# Runs a command in the signed-in user's desktop session on this Mac and
# prints its output. Use it over SSH: an SSH session cannot open the login
# Keychain, where agy keeps its sign-in, so agy looks signed out there.
# The job starts in the current folder with Homebrew and ~/.local/bin on PATH.
# SSH environment variables are not passed on; set them in the command.
#   ./mac-gui.sh 'SKIFF_REAL_PROVIDERS=1 cargo test --manifest-path src-tauri/Cargo.toml -- --ignored live_antigravity'
set -eu
[ $# -eq 1 ] || { echo "usage: mac-gui.sh 'command'" >&2; exit 2; }
uid=$(id -u)
label="local.skiff.gui.$$"
dir=$(mktemp -d)
cleanup() {
  launchctl bootout "gui/$uid/$label" 2>/dev/null || true
  [ -n "${tail_pid:-}" ] && kill "$tail_pid" 2>/dev/null || true
  rm -rf "$dir"
}
trap cleanup EXIT INT TERM
cat > "$dir/run.zsh" <<SCRIPT
export PATH=/opt/homebrew/bin:\$HOME/.local/bin:\$PATH
cd $(printf '%q' "$PWD") || exit 1
$1
SCRIPT
cat > "$dir/job.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>$label</string>
<key>ProgramArguments</key><array><string>/bin/zsh</string><string>-c</string><string>/bin/zsh $dir/run.zsh; echo \$? &gt; $dir/status</string></array>
<key>StandardOutPath</key><string>$dir/out</string>
<key>StandardErrorPath</key><string>$dir/out</string>
<key>RunAtLoad</key><true/>
</dict></plist>
PLIST
: > "$dir/out"
launchctl bootstrap "gui/$uid" "$dir/job.plist"
tail -n +1 -f "$dir/out" & tail_pid=$!
while [ ! -s "$dir/status" ]; do sleep 1; done
sleep 1
exit "$(cat "$dir/status")"
