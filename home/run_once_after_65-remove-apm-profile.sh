#!/bin/sh
# Linux/macOS: run_once_after_65-remove-apm-profile.sh
# One-time cleanup of the retired APM profile, which was replaced by native plugin
# marketplaces (see run_after_60-sync-agent-plugins and docs/architecture.md).
# Deletes the files recorded in the APM ownership ledger only when their content still
# matches the recorded SHA-256, prunes the folders that become empty, and finally deletes
# the APM state folder. The apm-p-* entries in the Claude Code and GitHub Copilot CLI
# settings are removed by their modify_settings.json templates.
# Fail-soft: problems are reported as warnings and the script always exits 0.

set -u

STATE_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/apm-profile"
LEDGER="$STATE_DIR/ownership.json"

warn() {
  printf 'warning: %s\n' "$*" >&2
}

if [ ! -f "$LEDGER" ]; then
  exit 0
fi

echo "==> Removing the retired APM profile recorded in $LEDGER"

# Python implementation: reads the ledger, deletes matching files, prunes empty folders and
# prints "<deleted> <kept>" as its last line. Exit status 2 means the ledger was unreadable.
PY_CLEANUP='
import hashlib, json, os, sys

ledger_path, home = sys.argv[1], os.path.abspath(sys.argv[2])
try:
    with open(ledger_path, encoding="utf-8") as handle:
        ledger = json.load(handle)
    files = ledger.get("files", {}) if isinstance(ledger, dict) else None
    if not isinstance(files, dict):
        raise ValueError("files is not an object")
except (OSError, ValueError) as exc:
    print("warning: cannot read the APM ownership ledger: %s" % exc, file=sys.stderr)
    sys.exit(2)

roots = [os.path.join(home, name) for name in (".agents", ".copilot", ".claude", ".github")]
stops = set(roots) | {os.path.join(home, ".agents", "skills")}

def under_root(path):
    return path not in stops and any(path.startswith(root + os.sep) for root in roots)

def prune(path):
    current = os.path.dirname(path)
    while under_root(current):
        try:
            os.rmdir(current)
        except OSError:
            break
        current = os.path.dirname(current)

deleted = kept = 0
for path, recorded in files.items():
    safe = (isinstance(path, str) and isinstance(recorded, str) and os.path.isabs(path)
            and ".." not in path.split(os.sep) and path.startswith(home + os.sep))
    if not safe:
        print("warning: keeping ledger entry outside the home folder: %r" % (path,), file=sys.stderr)
        kept += 1
        continue
    if os.path.islink(path) or not os.path.isfile(path):
        if os.path.lexists(path):
            kept += 1
        continue
    try:
        with open(path, "rb") as handle:
            current = hashlib.sha256(handle.read()).hexdigest()
    except OSError as exc:
        print("warning: cannot read %s: %s" % (path, exc), file=sys.stderr)
        kept += 1
        continue
    if current != recorded.lower():
        print("==> Keeping modified file: %s" % path)
        kept += 1
        continue
    try:
        os.remove(path)
    except OSError as exc:
        print("warning: cannot delete %s: %s" % (path, exc), file=sys.stderr)
        kept += 1
        continue
    deleted += 1
    prune(path)

print("%d %d" % (deleted, kept))
'

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{ print $1 }'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{ print $1 }'
  else
    return 1
  fi
}

# Remove empty folders above a deleted file while they are strictly under one of the
# managed roots. The roots themselves and ~/.agents/skills are always kept.
prune_dirs() {
  current=$(dirname "$1")
  while :; do
    case "$current" in
      "$HOME/.agents" | "$HOME/.agents/skills" | "$HOME/.copilot" | "$HOME/.claude" | "$HOME/.github") break ;;
      "$HOME/.agents/"* | "$HOME/.copilot/"* | "$HOME/.claude/"* | "$HOME/.github/"*) ;;
      *) break ;;
    esac
    rmdir "$current" 2>/dev/null || break
    current=$(dirname "$current")
  done
}

# jq implementation of the same cleanup for systems without python3.
cleanup_with_jq() {
  if ! command -v sha256sum >/dev/null 2>&1 && ! command -v shasum >/dev/null 2>&1; then
    warn "Neither sha256sum nor shasum was found; leaving the APM profile in place."
    return 2
  fi
  if ! entries=$(jq -r '(.files // {}) as $f | if ($f | type) == "object" then $f | to_entries[] | [.key, (.value | tostring)] | @tsv else error("files is not an object") end' "$LEDGER"); then
    warn "Cannot read the APM ownership ledger: $LEDGER"
    return 2
  fi

  deleted=0
  kept=0
  tab=$(printf '\t')
  while IFS=$tab read -r path recorded; do
    [ -n "$path" ] || continue
    case "$path" in
      */../* | */.. | */./*) safe=0 ;;
      "$HOME/"*) safe=1 ;;
      *) safe=0 ;;
    esac
    if [ "$safe" -ne 1 ]; then
      warn "Keeping ledger entry outside the home folder: $path"
      kept=$((kept + 1))
      continue
    fi
    if [ -L "$path" ] || [ ! -f "$path" ]; then
      if [ -e "$path" ] || [ -L "$path" ]; then
        kept=$((kept + 1))
      fi
      continue
    fi
    if ! current=$(sha256_of "$path") || [ -z "$current" ]; then
      warn "Cannot hash $path"
      kept=$((kept + 1))
      continue
    fi
    recorded=$(printf '%s' "$recorded" | tr -d '\r' | tr 'A-F' 'a-f')
    if [ "$current" != "$recorded" ]; then
      echo "==> Keeping modified file: $path"
      kept=$((kept + 1))
      continue
    fi
    if ! rm -f "$path"; then
      warn "Cannot delete $path"
      kept=$((kept + 1))
      continue
    fi
    deleted=$((deleted + 1))
    prune_dirs "$path"
  done <<EOF
$entries
EOF
  echo "$deleted $kept"
}

if command -v python3 >/dev/null 2>&1; then
  counts=$(python3 -I -c "$PY_CLEANUP" "$LEDGER" "$HOME")
  status=$?
elif command -v jq >/dev/null 2>&1; then
  counts=$(cleanup_with_jq)
  status=$?
else
  warn "Neither python3 nor jq was found; leaving the APM profile in place."
  exit 0
fi

if [ "$status" -ne 0 ]; then
  # Print any progress lines produced before the failure, then keep the state folder.
  printf '%s\n' "$counts" | sed '$d'
  warn "APM profile cleanup did not finish; the state folder $STATE_DIR was kept."
  exit 0
fi

# Everything but the last line is progress output; the last line is "<deleted> <kept>".
printf '%s\n' "$counts" | sed '$d'
summary=$(printf '%s\n' "$counts" | tail -n 1)
deleted=${summary% *}
kept=${summary#* }

if rm -rf "$STATE_DIR"; then
  echo "==> Removed the APM state folder $STATE_DIR"
else
  warn "Cannot delete the APM state folder $STATE_DIR"
fi

echo "==> APM profile cleanup finished: $deleted file(s) deleted, $kept file(s) kept"
exit 0
