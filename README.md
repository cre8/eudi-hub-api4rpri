# eudi-hub-api4rpri

Unofficial mirror: NestJS middleware that reads the [EUDI Hub Transparency API](https://eudi-hub.gov.de/api/docs)
(interim, non-standard, v1.0.0) and serves the same register as an **API4RPRI**
following ETSI EN 319 486 draft V0.0.3 (ESI(26)000880, 2026-11-23) and its
OpenAPI document `api4rpri.yaml` 0.0.6 (`assets/api4rpri.yaml`).

The [EUDI Hub Monitor](monitor/README.md), a site on top of it, is in `monitor/`. The image contains it, and with `MONITOR_URL`
the service shows it on a host name of its own. Without that setting there is only the API4RPRI.

```bash
npm install
npm run build
PORT=3486 PUBLIC_BASE_URL=http://localhost:3486 npm start
BASE=http://localhost:3486 node test/e2e.mjs   # about 160 checks against a running instance
node test/sync.mjs                             # sync guards against a fake hub
node test/notify.mjs                           # new attestation requests: detection and feed
node test/subscriptions.mjs                    # webhook and e-mail subscriptions
node test/verify.mjs                           # verification helper against the service's Merkle tree
node test/analysis.mjs                         # analysis resources against a fake hub (needs no running instance)
node test/site.mjs                             # the monitor as the service serves it (needs the built site, see monitor/README.md)
node test/e2e-local.mjs                        # the checks of e2e.mjs against an instance of its own with synthetic data (run in CI)
```

## Deployment (rootless Podman + Quadlet, behind Traefik)

**Image:** `ghcr.io/cre8/eudi-hub-api4rpri`, built for linux/amd64 and linux/arm64 by `.github/workflows/image.yml` on every push to `main` (`:latest`, `:sha-<short>`) and on tags `v*` (`:1.2.3`, `:1.2`).

The target server runs rootless Podman 5.4 with Quadlet: one folder per project in `~/.config/containers/systemd/`, the shared network unit `networks/root_tr.network`, and Traefik v2.11 (`--providers.docker.network=root_tr`, entrypoint `websecure`, resolver `myresolver`). The units in `deploy/quadlet/eudi-hub-api4rpri/` follow that layout:

| File | Content |
|---|---|
| `eudi-hub-api4rpri.container` | the service with `ghcr.io/cre8/eudi-hub-api4rpri:latest`, on `root_tr.network`, Traefik labels for `registrar.eudi-wallet.dev` and for the monitor on `monitor.eudi-wallet.dev`, health check, `Restart=always`, `AutoUpdate=registry` |
| `eudi-hub-api4rpri.volume` | volume `eudi-hub-api4rpri-data` for `/data` |
| `eudi-hub-api4rpri-notify.volume` | volume `eudi-hub-api4rpri-notify` for `/notify` (subscriptions, not backed up) |
| `eudi-hub-api4rpri.env.example` | the application settings (see Configuration) |

On the server, as the user that runs the other containers (no checkout needed):

```bash
mkdir -p ~/.config/containers/systemd/eudi-hub-api4rpri && cd ~/.config/containers/systemd/eudi-hub-api4rpri
for f in eudi-hub-api4rpri.container eudi-hub-api4rpri.volume eudi-hub-api4rpri-notify.volume eudi-hub-api4rpri.env.example; do
  curl -fsSLO https://raw.githubusercontent.com/cre8/eudi-hub-api4rpri/main/deploy/quadlet/eudi-hub-api4rpri/$f
done
mv eudi-hub-api4rpri.env.example eudi-hub-api4rpri.env && chmod 600 eudi-hub-api4rpri.env
systemctl --user daemon-reload
systemctl --user start eudi-hub-api4rpri
journalctl --user -u eudi-hub-api4rpri -f
```

Update to the latest image: `podman auto-update` (or enable `systemctl --user enable --now podman-auto-update.timer` for a daily check). Pin a version by setting `Image=ghcr.io/cre8/eudi-hub-api4rpri:<version>` instead.

`podman auto-update` replaces the image, not the units. When they have changed here, download all of them again (the env file stays as it is):

```bash
cd ~/.config/containers/systemd/eudi-hub-api4rpri
for f in eudi-hub-api4rpri.container eudi-hub-api4rpri.volume eudi-hub-api4rpri-notify.volume; do
  curl -fsSLO https://raw.githubusercontent.com/cre8/eudi-hub-api4rpri/main/deploy/quadlet/eudi-hub-api4rpri/$f
done
systemctl --user daemon-reload
systemctl --user restart eudi-hub-api4rpri
```

If systemd then says `Unit eudi-hub-api4rpri.service not found`, Podman could not read the container file, for example because a volume file it names is missing. This shows the reason: `/usr/lib/systemd/system-generators/podman-system-generator --user --dryrun 2>&1 | grep -i convert`.

- The container runs as user `node`. Port 3000 is reachable only on `root_tr`, so only through Traefik.
- **The volume `eudi-hub-api4rpri-data` is backed up nightly** (restic, encrypted, to Google Drive; restore-tested): see [deploy/backup/README.md](deploy/backup/README.md). It holds the event log, `log_id` and the signing keys. Losing it starts a new log (new `log_id`, epoch 1) with a new trust anchor, and every earlier signed statement and tree head becomes unverifiable.
- The units start at boot (lingering is enabled for the user).
- Alternative without Quadlet: `cp .env.example .env && podman-compose up -d` uses `docker-compose.yml` with the same labels. Containers started that way are not restarted after a reboot unless `podman-restart.service` is enabled.
- To use registrar-issued signing keys: add `Volume=%h/eudi-hub-api4rpri-keys:/keys:ro,Z` and set the three `SIGNING_*` paths in the env file.

### Moving the monitor to this server

`monitor.eudi-wallet.dev` was a Cloudflare Worker before. To move it:

1. Wait until the server has the image with the site (`podman auto-update`).
2. In Cloudflare, remove the custom domain `monitor.eudi-wallet.dev` from the Worker `eudi-hub-monitor`. If its DNS record is still there afterwards, delete it. Then add a record `monitor` that points where `registrar` does (for example a CNAME to `registrar.eudi-wallet.dev`), *DNS only*.
3. On the server, download the units again and restart, with the commands [above](#deployment-rootless-podman--quadlet-behind-traefik). Traefik now asks for the certificate, which is why the DNS record comes first.

Check: `curl -sS https://monitor.eudi-wallet.dev/api/vocabulary | head -c 200`. After that the Worker can be deleted.

### Server prerequisites

1. **DNS:** `registrar.eudi-wallet.dev` and `monitor.eudi-wallet.dev` must be *DNS only* (not Cloudflare-proxied) and point at the server before the service starts, because `myresolver` uses the TLS-ALPN challenge. Traefik v2 does not retry a failed certificate request by itself; restarting this service makes it ask again.
2. **TLS 1.3 only (PRO-5.8-02):** comes from Traefik's `default` TLS option, set through the file provider on the server (2026-12-22):

   ```yaml
   # /home/mimo/traefik-dyn/tls.yml, mounted read-only into Traefik at /etc/traefik/dyn
   tls:
     options:
       default:            # every router without its own tls.options
         minVersion: VersionTLS13
       tls13:
         minVersion: VersionTLS13
   ```

   `core/core-traefik.container` has `Volume=/home/mimo/traefik-dyn:/etc/traefik/dyn:ro` and `--providers.file.directory=/etc/traefik/dyn --providers.file.watch=true` in `Exec=`. The router deliberately sets no `tls.options` of its own: when routers on one Traefik use different TLS options, Traefik answers `421 Misdirected Request` to browsers that reuse one HTTP/2 connection for several of its sites.

Tested in a rootless Podman VM with this layout, Traefik v2.11 and these units: the container becomes healthy, all e2e checks pass through Traefik, and a restart keeps `log_id` and the events.

### Crash safety

The event log is written so that a crash, a kill or a full disk never leaves it half written. Each batch of events (one sync) goes to `events.jsonl` in one write and is flushed to disk; only then does `events.commit.json` (replaced atomically) record the new length, and only then are the events served. At startup everything after the committed length is discarded, so a batch is either complete or absent, and a cut-off line cannot stop the service from starting. Discarded events were never served, and the next sync derives them again. A log written before this change (no commit file) is taken up to its last complete line. `log.json`, `sync.json` and the generated keys are replaced atomically too. `node test/crash.mjs` (also run in CI) checks these cases, including 25 rounds of SIGKILL during appends.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `PUBLIC_BASE_URL` | `http://localhost:$PORT` (env file: `https://registrar.eudi-wallet.dev`) | API base URL = register identifier (`registry_uri`, `iss`) |
| `HUB_BASE_URL` | `https://api.eudi-hub.gov.de/transparency` | Source |
| `SYNC_INTERVAL_MS` | `3600000` | Polling interval (the hub publishes a new snapshot about every two hours; ETag makes polls in between cheap) |
| `HEALTH_MAX_SYNC_AGE_HOURS` | `6` | `/health` answers 503 when the last successful sync is older than this (and than three polling intervals) |
| `MONITOR_URL` | – | Where the [monitor](monitor/README.md) is, e.g. `https://monitor.eudi-wallet.dev`. Requests for this host name get the site, and under `/api` what it uses of `/x`, and nothing else of the service; the proxy must pass the `Host` header on. What is for people leads there: the feed of new requests, the CSV download, the page for notifications and the links in mails. Empty: no site, and those links lead to `/ui` and `/x` |
| `DATA_DIR` | `./data` | Event log (`events.jsonl`), log identity, sync state, keys |
| `REGISTRAR_ID`, `REGISTER_COUNTRY` | `DE-EUDI-HUB-MIRROR`, `DE` | Discovery document. As a mirror, do not use the hub's own identifier |
| `MIRROR_OPERATOR` | – | Who runs the mirror, shown in `x_mirror.operator` |
| `OPERATED_FOR_REGISTRAR` | `false` | `true` only when the service is run by the registrar or on its behalf: removes the mirror notice (see Mirror notice) and makes `DE-EUDI-HUB` the default `REGISTRAR_ID` |
| `CANCEL_AFTER_SNAPSHOTS` | `3` | A WRP is recorded as cancelled after it was absent from this many hub snapshots in a row, and for `CANCEL_AFTER_HOURS` |
| `CANCEL_AFTER_HOURS` | `48` | The least time a WRP must be absent before it is recorded as cancelled. `0`: only the snapshots count |
| `MAX_MISSING_PERCENT` | `10` | A hub snapshot is refused when more than this share of the registered WRPs (but at least one) is newly absent from it |
| `DEFAULT_SERVICE_IDENTIFIER` | `default` | `serviceIdentifier` of the one service built per WRP |
| `SOURCE_CA_URLS` | the hub's `root.pem`, `access-certificates.pem` and `registration-certificates.pem` under `https://eudi-hub.gov.de/trust/` | Comma-separated URLs of the CA certificates of the source (PEM or DER), read at every sync and kept in `DATA_DIR/source-ca.pem`. Empty: none are read |
| `SOURCE_CA_PATH` | – | PEM bundle with further CA certificates of the source |
| `EARLIER_CHANGES_PATH` | `assets/earlier-changes.json` for the default `HUB_BASE_URL`, otherwise empty | JSON file with changes of the register seen before the event log began, added to `/x/changes` (see Analysis). Empty: none. The service does not start when the file is missing |
| `SIGNING_KEY_PATH`, `SIGNING_CHAIN_PATH`, `TRUST_ANCHOR_PATH` | – | PEM files of a real signing key; otherwise a local trust anchor and signing certificate are generated in `DATA_DIR/keys` |
| `NOTIFICATIONS_ENABLED` | `false` | `true` turns on webhook and e-mail subscriptions (see Notifications) |
| `NOTIFY_DATA_DIR` | `./notify` (image: `/notify`) | Subscriptions and the key of their tokens. Must not be in `DATA_DIR` |
| `MAIL_FROM` | – | Sender of the mails, `Name <address>`. Without it, and one of the two ways to send, only webhooks are offered |
| `SMTP_URL` | – | Sends by an SMTP server: `smtp://user:password@host:587` with STARTTLS, or `smtps://…:465` |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | – | Sends by the REST API of Cloudflare Email Sending, with a token that has the permission *Email Sending: Edit*. Comes before `SMTP_URL` |
| `PRIVACY_NOTICE_URL` | – | A privacy notice somewhere else, linked where people subscribe and in every mail. E-mail needs this or the page of the monitor |
| `PRIVACY_OPERATOR`, `PRIVACY_ADDRESS`, `PRIVACY_EMAIL`, … | – | The privacy notice as a page of the monitor (see Privacy notice) |
| `MAX_SUBSCRIPTIONS` | `1000` | Total limit, including unconfirmed ones |

## How it works

The hub shows only its current state. The middleware turns every hub snapshot
into **events** of an append-only log (clause 5.6) and derives every
response from that log with the rules of **Annex C**, so it can serve all
the resources of Table 1, including earlier register states, signed
statements and Merkle proofs. None of these exist in the hub.

| Hub change | Event(s) appended |
|---|---|
| WRP appears, or its registered data or status changes | `registration_recorded` with a registration record (A.2.15) signed by the middleware |
| WRP not listed in `CANCEL_AFTER_SNAPSHOTS` (3) hub snapshots in a row and for `CANCEL_AFTER_HOURS` (48) | `registration_recorded` with `registration_status: cancelled` |
| New certificate | `certificate_issued` (access certificate PEM → `application/pkix-cert` DER; registration certificate → `application/jwt`) |
| Certificate status `revoked` | `certificate_revoked` with the hub's `revokedAt` as `effective_at` |

Records come before issuances, and issuances before revocations (PRO-5.6.2-02/03).

### Sync guards

An event can never be removed from the log, so a bad answer of the hub must not become one. A snapshot is applied as a whole or not at all:

- **Incomplete answers are refused.** The list must have as many WRPs as its own `pagination.total`, and every page must be of the same snapshot.
- **Mass disappearance is refused.** When more than `MAX_MISSING_PERCENT` of the WRPs with a registration that is not cancelled are newly absent (an empty list, for example), the sync fails and no event is written. `/status` shows the reason in `sync.lastError`, and the next poll tries again. If that many WRPs really left the register, raise `MAX_MISSING_PERCENT` until the snapshot is applied. WRPs that an accepted snapshot already missed do not count again: while they wait for their cancellation, a few departures at a time would add up to a refusal that never ends.
- **Cancellation waits.** A WRP that the hub no longer lists is recorded as cancelled only after `CANCEL_AFTER_SNAPSHOTS` different hub snapshots in a row **and** at least `CANCEL_AFTER_HOURS` after it was first absent. The hub publishes about every two hours, also when nothing changed, so the snapshots alone would be over in four hours. They still count, so that a hub that stops publishing cancels nobody. Until then `/status` lists it under `sync.missing`. If it comes back, nothing is recorded.
- **An announced revocation is not a revocation.** The hub can give a certificate a `revokedAt` in the future while its status is still `valid`. `certificate_revoked` is appended only when the status is `revoked`; until then the date is in `x_source` (see Extensions).
- **Unknown statuses are not cancellations.** `active`, `suspend…` and `cancelled`/`canceled`/`revoked`/`withdrawn`/`terminated`/`deregistered` are mapped. With any other hub status a registered WRP keeps its recorded status, and a new WRP is not recorded until its status is known. Both are logged as warnings.

`node test/sync.mjs` (also run in CI) checks these cases against a fake hub.

## Mirror notice

Unless `OPERATED_FOR_REGISTRAR=true`, the service says that it is not the registrar:

- the discovery document has the extension member `x_mirror` (`unofficial`, `notice`, `operator`, `source_api`, `source_registry_url`, `source_snapshot_at`, `last_synced_at`), described in the instance OpenAPI document;
- `registrar_id` defaults to `DE-EUDI-HUB-MIRROR`;
- signed statements carry the claim `x_mirror` (`unofficial`, `source_api`);
- the title and description of `/openapi.yaml` and a banner on `/docs` carry the notice.

The answers of the analysis (see Analysis) do not repeat it: the notice is in the discovery document and in the OpenAPI document that describe them.

Registration records are unchanged (their content is what the change detection compares). The host name is not covered: `registrar.eudi-wallet.dev` still reads like a registrar.

## Monitoring

The service keeps answering when it can no longer read the hub, for example because the format of the hub data changed or a sync was refused. So watch `/health` with an uptime service: it answers 503 when the last successful sync is too old, with the last error. A poll that finds nothing new is a successful sync; `hub_synced_at` says how old the hub's own data is.

The container's own health check stays on `/status`. A restart does not help against old data.

## Extensions

None of this is part of EN 319 486. Resources are under `/x`, members are named `x_…`, and all of it is described in the instance OpenAPI document (`/openapi.yaml`, tag "Extensions"). The discovery document lists the URLs in `x_extensions`.

| What | Where |
|---|---|
| **Lookup by certificate** | `GET /x/certificates/{id}` returns the certificate with its status, the WRP, the intended use and the issue and revocation events. `id` is the fingerprint (`sha-256:<hex>`, bare hex, or base64url as in `x5t#S256`) or the `jti` of a registration certificate. Takes `as_of_sequence` / `evaluated_at` and is available as a signed statement, like `/wrp` |
| **Dates and intended uses of the hub** | `x_source` in every WRP: the hub's `id`, `earliestKnownAt`, and the hub's own list of intended uses with `createdAt`, `revocationDate`, `status` and `certificateBacked`. `x_source` in an intended use has the hub's `createdAt`, `status` and `revocationDate` for it |
| **Revocations as the hub states them** | `x_source` in a certificate: `revokedAt` and `revocationReason` of the hub. The date can lie in the future (an announced revocation; `status` is still `valid`), and the reason is the hub's own value, for example `affiliationChanged`. In the registration record this is the list `x_source.certificateRevocations` |
| **Supervisory authority without contact data** | `x_source.supervisoryAuthority` (`name`, `country`) in a WRP, when the hub gives neither email, phone nor URI for it |
| **Certificate check** | `x_verification` in every certificate: `verified`, `failed` or `issuer_unknown`, the issuing CA, and `subjectMatchesWrp`. The CA certificates used are at `/x/source-ca.pem` |
| **Download** | `GET /x/export` lists the files of a register state with URL, size and SHA-256; as a signed statement it vouches for them. `wrp.jsonl` has one WRP per line. The URL names a fixed state, so the file never changes |
| **Event stream** | `GET /x/events/stream` (Server-Sent Events): new events as they are published. `after_sequence` or `Last-Event-ID` replays everything after a sequence number, so a client that reconnects misses nothing |
| **Feed** | `GET /x/feed.atom`: the latest 50 events, optionally `?wrp_id=` |
| **New attestation requests** | `GET /x/attestation-requests.atom`: an entry when a WRP requests a `vct` or doctype for the first time. Optional `?identifier=` (wrpId or another identifier, also one that is not registered yet), `credentialMeta=` (up to 20 times: any of them) and `credentialFormat=`. See below |
| **Analysis** | Statistics, search, history and data quality of the register, see [Analysis](#analysis) |
| **Page for people** | `/ui`: search, and one page per WRP with its registration, intended uses and certificates. A browser that opens `/` is sent there |
| **Health** | `GET /health`: 200 while the register data is kept up to date, otherwise 503, see [Monitoring](#monitoring) |
| **Verification helper** | `tools/api4rpri-verify.mjs`, see below |

How the hub data gets there:

- **`x_source` is part of the registration record**, so it is in the log and every earlier state has it. A change of the hub's intended uses is therefore a new record, and so is a new, changed or withdrawn revocation date. When an announced revocation takes effect as announced, only `certificate_revoked` is added. The first sync after an upgrade from a version without some of these members writes one new record for every WRP that has data for them.
- **`earliestKnownAt`** is the earliest time the hub data carries for the WRP: creation of an intended use or provided attestation, or the start of validity of a certificate. The hub publishes no registration date, so this is an upper bound: the WRP was registered no later. `firstRegisteredAt` stays the time this service first saw it.
- **`x_verification` covers signatures only**: that an access certificate was issued by one of the hub's CAs, and that a registration certificate was signed with a certificate one of them issued. Period of validity and revocation are in `status`. CA certificates are only ever added, so a result can change from `issuer_unknown` to `verified` and never back. The CA certificates are read from the hub's website over TLS; this is the same trust as reading the register data from the hub.
- **The API is read-only** (API-5.1.1-05). The one exception is `/x/subscriptions`, and only when notifications are turned on.

### New attestation requests

`/x/attestation-requests.atom` is derived from the event log. A request is new when a WRP requests a type, in one format, that it did not request before. The types are read from the registration certificates and from the hub's own list of intended uses, so a request without a registration certificate counts too and is marked.

- No entry: renewed certificates, further claims of a type already requested, a type dropped and requested again, cancelled WRPs, and revoked or expired certificates.
- What was in the register at the first sync is not new, nor is what a sync adds only because the mapping changed. `sync.json` keeps the sequence numbers of such syncs (`remaps`).
- Values are compared exactly. The PID, for example, is requested under several types: `urn:eudi:pid:de:1`, `eu.europa.ec.eudi.pid.1` and others.
- An unknown parameter is an error, because a filter with a typing error in its name would match everything.

### Notifications

With `NOTIFICATIONS_ENABLED=true`, people and systems can subscribe to new attestation requests, by webhook or by e-mail. The filter is the one of the feed. Design and decisions: [docs/proposals/notifications.md](docs/proposals/notifications.md).

People use the page "Notifications" of the [monitor](monitor/README.md). The buttons "Notify me" there open it with the party or the credential filled in (`/#/notify?party=…&type=…`). It is in English and German, the mails are in English, and their links lead to the monitor too. A webhook can be checked and deleted there with its ID and token. `/ui` has a form of its own (`/ui#/subscribe?identifier=…&type=…&lang=de`), which is the one in use without `MONITOR_URL`; links from mails sent before keep working. Only the one-click unsubscribe of mail programs always goes to `PUBLIC_BASE_URL`. For a webhook by API:

```bash
curl https://registrar.eudi-wallet.dev/x/subscriptions -H 'Content-Type: application/json' \
  -d '{"channel":"webhook","url":"https://example.com/hook","filter":{"credentialMeta":["urn:eudi:pid:de:1"]}}'
```

| Request | Purpose |
|---|---|
| `GET /x/subscriptions` | channels that are offered |
| `POST /x/subscriptions` | subscribe |
| `GET`, `DELETE /x/subscriptions/{id}` | read or delete a webhook, with `Authorization: Bearer <token>` |
| `POST /x/subscriptions/{id}/confirm`, `…/unsubscribe` | used by the links in mails |
| `GET /x/attestation-types` | the types requested today, with the number of WRPs (always on) |

- **Webhook:** the URL first receives a message of type `verification` and has to return its `challenge`, as plain text or as `{"challenge": "…"}`. The answer to the subscriber has the token, once. Only `https` on port 443 and public addresses are accepted, and redirects are not followed.
- **E-mail:** double opt-in. An unconfirmed address is deleted after 48 hours, and unsubscribing deletes it at once.
- **Delivery** is at least once: drop duplicates by the `id` of a match. A failed delivery is repeated after 1, 5 and 30 minutes, then after 2, 6 and every 12 hours. After 7 days the subscription is paused, and 30 days later deleted.
- **Signature:** `X-Api4rpri-Signature` is a detached JWS (RFC 7515, appendix F) over the exact body. Insert the base64url of the body between the two dots and check it like a signed statement. Also check that `url` in the body is your own.
- **Limits:** 10 new subscriptions per client address and hour, 3 confirmation mails per address and day, 20 new webhooks per host and hour. The client address comes from `X-Forwarded-For` of a proxy on a private network. If Traefik does not see the real address (possible with rootless Podman), all clients share these limits.
- **Bounces** that arrive later are not detected.
- **Mail server not reached:** the log then says, for example, `SMTP connection to smtp.example.com:465 failed: ETIMEDOUT`. Many hosting providers block outgoing ports 25 and 465. Port 587 is usually open, but Cloudflare's SMTP server has only port 465; use its REST API instead (`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`), which needs only HTTPS.
- `/status` shows how many subscriptions are active, pending, paused and failing.

To turn it on, the server needs the units `eudi-hub-api4rpri-notify.volume` and the changed `.container`; without that volume the subscriptions are lost at the next update of the image. For e-mail, SPF, DKIM and DMARC have to be set up for the domain in `MAIL_FROM`, and the operator has to provide the privacy notice.

#### Privacy notice

With the settings below the monitor has the page `#/privacy`, in English and German, linked from the footer, the form to subscribe and every mail. It covers visits to the site and the notifications. The text says what the program does; what only the operator knows comes from the settings. If one of them is missing or wrong, the service starts without the page and without e-mail, and its log names what is missing (`journalctl --user -u eudi-hub-api4rpri`). Write the values without quotes. They are public.

| Variable | Meaning |
|---|---|
| `PRIVACY_OPERATOR`, `PRIVACY_ADDRESS`, `PRIVACY_EMAIL` | Who is responsible: name, postal address, e-mail address |
| `PRIVACY_AUTHORITY`, `PRIVACY_OFFICER` | Optional: the supervisory authority; the contact of the data protection officer |
| `PRIVACY_HOSTING` | Hosting provider and country, or `own` for a server of your own |
| `PRIVACY_MAIL_PROVIDER`, `PRIVACY_MAIL_LOG_DAYS` | With e-mail: company, address and country of the mail provider, and for how many days it keeps delivery logs |
| `PRIVACY_TRANSFER`, `PRIVACY_TRANSFER_DE` | `none`, or a sentence in each language about processing outside the EU/EEA: the country, the safeguard, and where a copy of it is available. `https://` addresses become links |
| `PRIVACY_LOG_DAYS` | After how many days the log of the service is deleted at the latest (`MaxRetentionSec` in `journald.conf`) |
| `PRIVACY_ACCESS_LOG_DAYS` | The same for the access logs of the reverse proxy; `0` if it writes none |

The service cannot check whether the notice is true. The operator has to see to it that

- there are data processing agreements with the mail and the hosting provider,
- the mail provider does not track opened mails and links, and does not keep the contents of mails (they have the links to confirm),
- the volume `eudi-hub-api4rpri-notify` is in no backup,
- addresses are removed from the block list of the mail provider on request (Cloudflare: *Suppressions*),
- subscriptions are deleted on request, and when mails to them bounce: stop the service, remove the entry from `subscriptions.json` in that volume, start it again.

The record of a confirmation is deleted when someone unsubscribes; after that the consent to earlier mails can no longer be proven. The text is no legal advice.

### Verification helper

`tools/api4rpri-verify.mjs` checks what the API serves without trusting the server. It needs Node.js 22 and nothing else, and its functions can be imported (`Api4rpri`, `verifyJws`, `merkleRoot`, `rootFromInclusion`, `consistent`).

```bash
node tools/api4rpri-verify.mjs https://registrar.eudi-wallet.dev audit --state head.json
```

| Command | Checks |
|---|---|
| `statement <path>` | signature and certificate chain of a signed statement, and that it answers the request made |
| `event <sequence>` | that the event is in the log: inclusion proof against the signed tree head |
| `audit` | reads the whole log, recomputes the root and compares it with the signed tree head; checks every registration record; with `--state <file>` also that the log only grew since the last run (consistency proof). Run regularly, this is a monitor of the log |
| `certificate <id>` | looks a certificate up and checks the signed answer |

Without `--trust-anchor <file>` the trust anchor is read from the server itself, which shows only that the answers are consistent. Pin the trust anchor to check who signed.

## Analysis

The resources below say what the register contains in aggregate. The [EUDI Hub Monitor](monitor/README.md) is built on them. `src/analysis/contract.ts` has the shape of every answer, and the instance OpenAPI document describes them (tag "Analysis").

| Resource | Content |
|---|---|
| `GET /x/vocabulary` | names of credentials, fields, purpose categories and data quality rules, and what was grouped |
| `GET /x/stats/overview` | numbers at a glance, registrations per week, latest events (`extended`) |
| `GET /x/stats/credentials`, `/x/stats/credential?id=` | who asks for a credential, who issues it, for what purposes |
| `GET /x/stats/fields?family=`, `/x/stats/field?key=` | which fields are asked for, and how many at once |
| `GET /x/stats/combinations?family=` | credentials and fields asked for in one intended use |
| `GET /x/stats/ecosystem` | supply and demand, supervisory authorities, certificates |
| `GET /x/uses` | intended uses by `family`, `category`, `field` |
| `GET /x/search`, `/x/search/options` | full-text search with filters, and the values of the filters |
| `GET /x/search.csv` | all matches of a search as a table, one line per intended use; `lang=en` or `de` |
| `GET /x/parties/{id}` | one party, by the hub's id |
| `GET /x/changes` | history, by `topic`, `kind`, `month`, `party` (the hub's id); `extended` |
| `GET /x/quality`, `/x/quality/findings?rule=` | what had to be repaired, and entries that look incomplete |

- **This is the service's interpretation, not register content.** Groupings, plain names, purpose categories and quality rules are its own. The answers are therefore JSON only (and CSV for the table), whatever the `Accept` header says, and never signed statements. For evidence use `/wrp` and the other resources of EN 319 486.
- **Latest state only.** `as_of_sequence` and `evaluated_at` are refused with 400. What is in effect, recent or about to expire is counted from `meta.hubSyncedAt`, the time of the hub's data, and not from the clock.
- **No answer before the first sync.** While the event log is empty, these resources answer 503. An empty register would be a wrong answer, and readers would keep it in place of their last good one.
- **Fits together or not:** answers with the same `meta.state` were computed from the same data. All answers have an ETag and may be kept for 60 seconds.
- **No answer grows without limit with the number of parties.** Lists have a `total` and are cut. `offset` and `limit` reach the rest; a larger `limit` than the maximum is taken as the maximum.

| List | Entries |
|---|---|
| search results, `/x/uses` | 50, at most 100 |
| `/x/changes` | 300, at most 500 |
| findings per rule | 100, at most 500 |
| parties named in statistics | 50; 100 in the table of fields |
| intended uses per purpose category or field | 50, the rest in `/x/uses` |
| graph of issuers and askers | the 200 parties with the most connections |
| certificates that expire within 90 days | 100 |

**History.** `/x/changes` has the dates the hub gives (registrations, revocations, also announced ones) and what comparing the registration records in the log shows: parties that appear, leave or return, removed intended uses and attestations, status changes. What is removed keeps its history; an announced revocation that is withdrawn leaves none. A party that moves to another `wrpId` under the same hub id, for example with its country, stays one party. `assets/earlier-changes.json` adds what the monitor saw between its first snapshot and the start of this log.

Two kinds of events are only given with `extended=true`, because readers of the first revision of the contract have no names for them:

- `credential-requested`: a party asks for a credential for the first time, whatever its type and format (`family`). The date is that of the intended use; for a credential that is added to a use already in the log it is the time this service saw it (`source` is then `snapshot`). This is close to the [feed of new attestation requests](#new-attestation-requests), which compares exact types and formats and has only what is new since the log began.
- `rp-changed`: name, contact, authority or another detail of a party is different. `changes` has the old and the new values; descriptions, email addresses and phone numbers are only named. What differs because the mapping of hub data changed is left out.

The number of `parties` of a month, and the filter `changed` of the search that it leads to, always count these two kinds as well.

**The table** can hold any text a party registers. A text that a spreadsheet would run as a formula begins with an apostrophe, also after a comma or semicolon within the text.

### Keeping the grouping current

New credential types show up as their own family until they are added to `FAMILIES` in `src/analysis/aliases.ts`. Field names that mean the same go into `CLAIM_ALIASES` there. `/x/vocabulary` publishes both mappings, so readers can check what was merged.

Plain field names (`LABELS`) and the parts of whole entries (`CLAIM_PARENTS`) are in `src/analysis/fields.ts`. A field without a plain name is shown under its registered path. Statistics about what is asked together count parties, not intended uses, so a party that registers the same request several times counts once.

Purpose categories (`src/analysis/categories.ts`) come from keywords in the German and English purpose texts. They sort; they do not judge. The data quality rules are in `src/analysis/quality.ts`.

Raise `ANALYSIS_RULES_VERSION` in `src/analysis/analysis.service.ts` with every such change, `API_REVISION` there with an addition to `contract.ts`, and `API_VERSION` with a change that breaks a reader. A new kind of event breaks readers that do not ask for it. The monitor in `monitor/` takes its types from `contract.ts`, so CI checks both together, and both are in one image.

`node test/analysis.mjs` (also run in CI) checks the rules, the history over several hub snapshots, limits, paging and caching against a fake hub, and the answers against the OpenAPI document.

## Mapping of hub data

| EN 319 486 | EUDI Hub |
|---|---|
| `wrpId` | `DP:DE-` + identifier of type `DatenuebermittlerPseudonymId` — the value the hub puts in `organizationIdentifier` / `sub` of its certificates (checked: 103/103 registration certificates) |
| `identifier[]` | `identifiers[]`; Handelsregisternummer → `semanticIdentifier` `NTRDE-…`, `officialRecord` from the court and register number; `typeCode` `OTHER` (Table A.16 has no trade-register type) |
| `legalPerson.legalName`, `tradeName` | `legalNames`, `displayName` |
| `supportURI` / `email` / `phone` | `contact.*` |
| `isPSB` | `isPublicSectorBody` |
| `supervisoryAuthority` | `name` = `legalNames[0]`, `formURI` = `uri`; without email, phone and uri it is only in `x_source.supervisoryAuthority` |
| `services[0]` | one service per WRP: `serviceTradeName` = `displayName`, `srvDescription` = `serviceDescriptions`, `intendedUseIds` = hub intended uses, `providesAttestations` from `providedAttestations` (one entry per vct/doctype) |
| `intendedUses[]` | from the claims `intended_use_id`, `purpose`, `privacy_policy`, `credentials` of the registration certificates (OVR-C.5); the hub's `intendedUseId` equals `intended_use_id` |
| `certificates[]` | `certificates[]`; validity taken from the certificates (notBefore/notAfter, iat/exp); `tokenId` = `jti` |
| `revocationReason` | CRLReason names mapped to Table 8; `affiliationChanged` → `unspecified`; the hub's value is in `x_source` of the certificate |

## Limits

- **Signatures are the middleware's, not the registrar's.** Registration records and signed statements are signed with the middleware key. Statements made by this mirror are evidence of what the mirror published, not of what the registrar decided. Configure `SIGNING_*` with a key of the registrar, or of a party acting on its behalf (API-5.2-14), for anything beyond testing.
- **History starts with the first sync.** `published_at`, `firstRegisteredAt`, `createdAt` etc. are the times the middleware observed the data. Changes that happen between two hub snapshots are seen only as their net effect. The dates the hub does publish are in `x_source` (see Extensions).
- **`registryURI` differs from the certificates.** The registration certificates name `https://eudi-hub.gov.de` (some name `https://eudi-hub.de`), while API-5.1.3-03 makes this API's base URL the register identifier.
- 3 hub intended uses without a registration certificate are not in `intendedUses` or `/intended-uses` (Annex C derives intended uses from certificates only). They are in `x_source.intendedUses` with `certificateBacked: false`. 23 registration certificates without `intended_use_id` state no intended use.
- One service per WRP, because the hub has no service concept.
- Partial matching approximates Unicode full case folding with upper- then lower-casing (handles ß → ss).
- TLS 1.3 (PRO-5.8-02) is enforced by Traefik (see Server prerequisites); rate limiting is left to the reverse proxy.

## Where the draft text and api4rpri.yaml 0.0.6 differ

The text prevails (OVR-B.1-01). The instance document at `/openapi.yaml` is
patched for the first two items:

1. Certificate status: text `not_valid_yet` (API-5.5.2-02, A.2.13); yaml `not_yet_valid`.
2. Service element: text `actsFor` (A.2.17); yaml `servedWRPServices`.
3. Clause B.1 names `info.version 0.0.5`, but the content of the draft (WrpReference, service model, change history 0.0.3) is that of yaml 0.0.6.
4. `Identifier.type` is [1..1] in Table A.2 but optional in the yaml; `typeCode` in the yaml also allows `NTR` and `PSD`, which Table A.16 does not list.
5. The yaml does not enforce "legalPerson or naturalPerson" (A.2.1) or "at least one of supportURI, email, phone".

## License

[Apache-2.0](LICENSE), except `assets/api4rpri.yaml`: ETSI's OpenAPI document from
Draft ETSI EN 319 486, which ETSI publishes under BSD-3-Clause (see its
`info.license`). The register data comes from the EUDI Hub and is not covered.
