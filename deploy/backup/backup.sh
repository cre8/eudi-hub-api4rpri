#!/bin/bash
# Nightly backup of the eudi-hub-api4rpri data volume (event log, log identity, signing keys,
# sync state) and its Quadlet units -> restic (encrypted) -> Google Drive via rclone.
# Same setup as ~/paperless/backup.sh and ~/backups/wallet-qa/backup.sh.
# Restore: see deploy/backup/README.md in github.com/cre8/eudi-hub-api4rpri, or ~/README.md.
set -euo pipefail
export PATH="$HOME/.local/bin:$PATH"
export RESTIC_REPOSITORY="${RESTIC_REPOSITORY:-rclone:gdrive:eudi-hub-api4rpri-restic}"
export RESTIC_PASSWORD_FILE="${RESTIC_PASSWORD_FILE:-$HOME/.config/restic/password}"
export RESTIC_CACHE_DIR="$HOME/.cache/restic"
CONTAINER=eudi-hub-api4rpri
VOLUME=eudi-hub-api4rpri-data
UNITS="$HOME/.config/containers/systemd/eudi-hub-api4rpri"
BASE="$HOME/backups/eudi-hub-api4rpri"
STAGE="$BASE/stage"
KEEP_LOCAL=14
mkdir -p "$STAGE"
umask 077

echo "[1/5] check sources"
podman volume exists "$VOLUME" || { echo "missing volume: $VOLUME" >&2; exit 1; }
[ -d "$UNITS" ] || { echo "missing: $UNITS" >&2; exit 1; }

echo "[2/5] consistent copy of the volume"
out="$STAGE/data-$(date -u +%Y%m%dT%H%M%SZ).tar.gz"
tmp="$out.tmp"
if [ "$(podman inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null)" = "true" ]; then
  # The service may append while we copy. Read the commit file before the event log: the copied
  # log is then at least as long as its commit, and a start cuts off anything after the commit.
  podman exec "$CONTAINER" sh -c 'cd /data && tar -cf - events.commit.json events.jsonl $(ls | grep -vx -e events.commit.json -e events.jsonl)' | gzip -9 > "$tmp"
else
  # Nothing writes to a stopped volume.
  podman volume export "$VOLUME" | gzip -9 > "$tmp"
fi

echo "[3/5] verify the copy"
python3 - "$tmp" <<'PY'
import io, json, sys, tarfile
with tarfile.open(sys.argv[1]) as t:
    names = {m.name.lstrip("./"): m for m in t.getmembers()}
    def read(n):
        return t.extractfile(names[n]).read()
    for n in ("events.jsonl", "events.commit.json", "log.json", "keys/signer.key.pem", "keys/signer.chain.pem", "keys/trust-anchor.pem"):
        if n not in names:
            sys.exit(f"backup lacks {n}")
    commit = json.loads(read("events.commit.json"))
    log = read("events.jsonl")
    if len(log) < commit["length"]:
        sys.exit(f"event log shorter ({len(log)}) than its commit ({commit['length']})")
    lines = [l for l in log[: commit["length"]].split(b"\n") if l]
    seqs = [int(json.loads(l)["sequence_number"]) for l in lines]
    if seqs != list(range(1, len(seqs) + 1)) or len(seqs) != commit["head"]:
        sys.exit(f"event log not contiguous: {len(seqs)} events, commit says {commit['head']}")
    print(f"ok: log {json.loads(read('log.json'))['log_id']}, {commit['head']} events")
PY
mv "$tmp" "$out"
ls -1t "$STAGE"/data-*.tar.gz | tail -n +$((KEEP_LOCAL + 1)) | xargs -r rm --

echo "[4/5] restic backup"
restic cat config >/dev/null 2>&1 || restic init
restic backup --quiet --tag eudi-hub-api4rpri --host new-server "$out" "$UNITS"

echo "[5/5] restic forget/prune"
restic forget --quiet --tag eudi-hub-api4rpri --keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune
restic snapshots --latest 1 --tag eudi-hub-api4rpri
echo "done"
