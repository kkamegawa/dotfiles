#!/bin/sh
# Linux/macOS: run_once_after_65-remove-apm-profile.sh
# One-time cleanup of the retired APM profile, which was replaced by native plugin
# marketplaces (see run_after_60-sync-agent-plugins and docs/architecture.md).
# Deletes the files recorded in the APM ownership ledger only when their content still
# matches the recorded SHA-256, prunes the folders that become empty, and finally deletes
# the APM state folder. The apm-p-* entries in the Claude Code and GitHub Copilot CLI
# settings are removed by their modify_settings.json templates.
# Entries outside the home folder, modified files, and files reached through a symlink
# (on the file or any folder between the home folder and the file) are preserved. Read,
# hash and delete errors are failures: when any occur the state folder and its ledger are
# kept so the cleanup can be retried manually.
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
# prints "<deleted> <preserved> <missing> <failed>" as its last line. Exit status 2 means
# the ledger was unreadable.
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

def linked_ancestor(path):
    # First folder strictly between the home folder and path that is a symlink, or None.
    current = os.path.dirname(path)
    while current.startswith(home + os.sep):
        if os.path.islink(current):
            return current
        current = os.path.dirname(current)
    return None

def prune(path):
    # Never enter or remove a linked folder.
    current = os.path.dirname(path)
    while under_root(current) and not os.path.islink(current):
        try:
            os.rmdir(current)
        except OSError:
            break
        current = os.path.dirname(current)

deleted = preserved = missing = failed = 0
for path, recorded in files.items():
    safe = (isinstance(path, str) and isinstance(recorded, str) and os.path.isabs(path)
            and ".." not in path.split(os.sep) and path.startswith(home + os.sep))
    if not safe:
        print("warning: keeping ledger entry outside the home folder: %r" % (path,), file=sys.stderr)
        preserved += 1
        continue
    link = linked_ancestor(path)
    if link is not None:
        print("warning: keeping %s because %s is a symlink" % (path, link), file=sys.stderr)
        preserved += 1
        continue
    if os.path.islink(path):
        print("warning: keeping %s because it is a symlink" % path, file=sys.stderr)
        preserved += 1
        continue
    if not os.path.lexists(path):
        missing += 1
        continue
    if not os.path.isfile(path):
        print("warning: keeping %s because it is not a regular file" % path, file=sys.stderr)
        preserved += 1
        continue
    try:
        with open(path, "rb") as handle:
            current = hashlib.sha256(handle.read()).hexdigest()
    except OSError as exc:
        print("warning: cannot read %s: %s" % (path, exc), file=sys.stderr)
        failed += 1
        continue
    if current != recorded.lower():
        print("==> Keeping modified file: %s" % path)
        preserved += 1
        continue
    try:
        os.remove(path)
    except OSError as exc:
        print("warning: cannot delete %s: %s" % (path, exc), file=sys.stderr)
        failed += 1
        continue
    deleted += 1
    prune(path)

print("%d %d %d %d" % (deleted, preserved, missing, failed))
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

# Print the first folder strictly between $HOME and the given path that is a symlink and
# succeed; fail when there is none.
linked_ancestor() {
  ancestor=$(dirname "$1")
  while :; do
    case "$ancestor" in
      "$HOME/"*) ;;
      *) return 1 ;;
    esac
    if [ -L "$ancestor" ]; then
      printf '%s\n' "$ancestor"
      return 0
    fi
    ancestor=$(dirname "$ancestor")
  done
}

# Remove empty folders above a deleted file while they are strictly under one of the
# managed roots. The roots themselves and ~/.agents/skills are always kept, and a linked
# folder is never removed or entered.
prune_dirs() {
  current=$(dirname "$1")
  while :; do
    case "$current" in
      "$HOME/.agents" | "$HOME/.agents/skills" | "$HOME/.copilot" | "$HOME/.claude" | "$HOME/.github") break ;;
      "$HOME/.agents/"* | "$HOME/.copilot/"* | "$HOME/.claude/"* | "$HOME/.github/"*) ;;
      *) break ;;
    esac
    [ ! -L "$current" ] || break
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
  preserved=0
  missing=0
  failed=0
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
      preserved=$((preserved + 1))
      continue
    fi
    if link=$(linked_ancestor "$path"); then
      warn "Keeping $path because $link is a symlink"
      preserved=$((preserved + 1))
      continue
    fi
    if [ -L "$path" ]; then
      warn "Keeping $path because it is a symlink"
      preserved=$((preserved + 1))
      continue
    fi
    if [ ! -e "$path" ]; then
      missing=$((missing + 1))
      continue
    fi
    if [ ! -f "$path" ]; then
      warn "Keeping $path because it is not a regular file"
      preserved=$((preserved + 1))
      continue
    fi
    if ! current=$(sha256_of "$path") || [ -z "$current" ]; then
      warn "Cannot hash $path"
      failed=$((failed + 1))
      continue
    fi
    recorded=$(printf '%s' "$recorded" | tr -d '\r' | tr 'A-F' 'a-f')
    if [ "$current" != "$recorded" ]; then
      echo "==> Keeping modified file: $path"
      preserved=$((preserved + 1))
      continue
    fi
    if ! rm -f "$path" || [ -e "$path" ]; then
      warn "Cannot delete $path"
      failed=$((failed + 1))
      continue
    fi
    deleted=$((deleted + 1))
    prune_dirs "$path"
  done <<EOF
$entries
EOF
  echo "$deleted $preserved $missing $failed"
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

# Everything but the last line is progress output; the last line holds the counts.
printf '%s\n' "$counts" | sed '$d'
summary=$(printf '%s\n' "$counts" | tail -n 1)
case "$summary" in
  *[!0-9\ ]* | "")
    warn "APM profile cleanup returned unexpected output; the state folder $STATE_DIR was kept."
    exit 0
    ;;
esac
# The summary holds only digits and spaces, so word splitting is safe.
# shellcheck disable=SC2086
set -- $summary
deleted=${1:-0}
preserved=${2:-0}
missing=${3:-0}
failed=${4:-0}
result="$deleted file(s) deleted, $preserved preserved, $missing already missing, $failed failed"

if [ "$failed" -gt 0 ]; then
  warn "APM profile cleanup finished with failures: $result."
  warn "The state folder $STATE_DIR and its ledger were kept. Fix the problems above and rerun this script manually to retry the cleanup."
  exit 0
fi

if rm -rf "$STATE_DIR"; then
  echo "==> Removed the APM state folder $STATE_DIR"
else
  warn "Cannot delete the APM state folder $STATE_DIR"
fi

echo "==> APM profile cleanup finished: $result"
exit 0
