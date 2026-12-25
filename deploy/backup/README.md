# Backup of the data volume

The volume `eudi-hub-api4rpri-data` holds the event log, the log identity (`log_id`) and the
signing keys. Losing it makes every published signed statement and tree head unverifiable, so it
is backed up every night.

| File | Installed at (on the server) |
|---|---|
| `backup.sh` | `~/backups/eudi-hub-api4rpri/backup.sh` (mode 700) |
| `eudi-hub-api4rpri-backup.service`, `.timer` | `~/.config/systemd/user/` |

`backup.sh`:

1. copies the volume while the service runs: `events.commit.json` is read before `events.jsonl`,
   so the copy is consistent (a batch written meanwhile is cut off at the next start; see
   "Crash safety" in the main README). A stopped volume is exported with `podman volume export`.
2. checks the copy: all files present, event log contiguous and as long as its commit. A copy
   that fails the check is not kept and the run fails.
3. keeps the last 14 copies in `~/backups/eudi-hub-api4rpri/stage/data-<UTC time>.tar.gz`.
4. `restic backup` (encrypted) of the newest copy and the Quadlet units to
   `rclone:gdrive:eudi-hub-api4rpri-restic` (created on the first run), then
   `forget --keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune`.

It uses the server's existing restic and rclone setup (`~/.local/bin`, passphrase
`~/.config/restic/password`, rclone remote `gdrive`), like the Paperless and Wallet QA backups.

```bash
# install
mkdir -p ~/backups/eudi-hub-api4rpri && chmod 700 ~/backups/eudi-hub-api4rpri
cp backup.sh ~/backups/eudi-hub-api4rpri/ && chmod 700 ~/backups/eudi-hub-api4rpri/backup.sh
cp eudi-hub-api4rpri-backup.service eudi-hub-api4rpri-backup.timer ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now eudi-hub-api4rpri-backup.timer

# run now / logs / list snapshots
systemctl --user start eudi-hub-api4rpri-backup.service
journalctl --user -u eudi-hub-api4rpri-backup.service
restic -r rclone:gdrive:eudi-hub-api4rpri-restic -p ~/.config/restic/password snapshots
```

The volume `eudi-hub-api4rpri-notify` (subscriptions) is left out on purpose: it holds e-mail
addresses, which would stay in the backups long after someone unsubscribed. If it is lost, people
have to subscribe again. The Quadlet units are backed up, and with them the SMTP password or
the Cloudflare token in the env file (encrypted by restic).

## Restore

```bash
systemctl --user stop eudi-hub-api4rpri
# newest local copy, or from Google Drive:
#   restic -r rclone:gdrive:eudi-hub-api4rpri-restic -p ~/.config/restic/password restore latest --target /tmp/r
#   (the copy is then in /tmp/r/home/mimo/backups/eudi-hub-api4rpri/stage/)
podman volume rm eudi-hub-api4rpri-data && podman volume create eudi-hub-api4rpri-data
gunzip -c <data-....tar.gz> | podman volume import eudi-hub-api4rpri-data -
systemctl --user start eudi-hub-api4rpri
```

The service starts with the restored log and keys and syncs whatever the hub changed since.
Restore-tested 2026-12-22: restored from Google Drive into a scratch container (no network,
`SYNC_DISABLED=true`); `log_id`, tree size 301, root hash and signing key equal to the live service.
