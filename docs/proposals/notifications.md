# Proposal: webhook and e-mail notifications

Status: accepted 2026-12-24, with the suggested answers to the [decisions](#decisions). All three steps are implemented. Where this text and the code differ, the README describes the code. Since 2026-12-25 the form and the pages behind the links in mails are also in the monitor, which people are led to when `MONITOR_URL` is set.

## Summary

People and systems can subscribe to one kind of news: **a relying party asks for an attestation type it did not ask for before.** A subscription narrows this down by relying party, by attestation type (`vct` or doctype), or both, and is delivered by webhook or by e-mail.

| Wish | Subscription |
|---|---|
| "Tell me when relying party X registers a request for a new attestation" | `identifier` = X |
| "Tell me when another relying party asks for this `vct` / doctype" | `credentialMeta` = the type |
| "Tell me when X starts asking for exactly this type" | both |

Both wishes are the same fact seen from two sides, so there is one detection, one filter and one message format.

The main consequences:

- `/x/subscriptions` becomes the only place that accepts something other than `GET`. All resources of EN 319 486 stay read-only.
- The service stores personal data (e-mail addresses) for the first time, and sends requests to addresses that strangers enter. Most of the design below deals with these two points.
- The feature is off by default.

The decisions taken are listed [at the end](#decisions).

## What counts as "new"

The event log has no event for "asks for a new attestation". Its events are whole registration records and certificates, so the fact has to be derived.

**Rule:** a relying party newly requests type T when it requests T, in one format, for the first time in the events of its `wrpId`. Cancelled relying parties and revoked or expired certificates do not count as requesting. T is read from two places:

| Source | Contains |
|---|---|
| Registration certificates (`credentials`) | what is certified, and what `/intended-uses` shows today |
| The hub's own list of intended uses (`x_source.intendedUses[].requestedCredentials`) | also the uses without a registration certificate |

The message says with `certificate_backed` whether a registration certificate names the type too. This is decided at the end of the sync, because records come before certificates in the log.

Consequences of this rule:

- A renewed certificate or a corrected address causes no notification.
- The result depends only on the log. After a crash the same matches are found again, and nothing extra has to be stored to detect them.
- A type that was dropped and later requested again is not reported a second time.
- More claims of a type already requested (first only the age, later also the address) are not reported. See decision 3.
- If a credential lists several `vct` values, each one counts as a type.
- Types are compared exactly and case-sensitively, like the filter `credentialMeta` today. A subscription to `urn:eudi:pid:1` does not cover a national type derived from it.

**No false alarms from the service itself.** The first sync, and the first sync after a change of the mapping (`MAPPING_VERSION`), add events that are new to the log but not new in the register. They cause no notifications. The affected range is saved before the events are appended, so a restart does not change that.

**Speed.** The service polls hourly. On 2026-12-23 and 24, changes arrived about every two hours, not once a day as assumed before. A notification would therefore usually arrive within a few hours after the hub has the change. Changes undone between two hub snapshots are never seen.

### Checked against the live register

Data of 2026-12-24: 55 relying parties, 89 intended uses, 355 events in the log.

- The hub's `requestedCredentials` have the structure `{format, meta: {vctValues | doctypeValue}, claims: [{path}]}`. The existing function for certificates (`rcCredentials`) already reads this form.
- 59 pairs of relying party and type are requested. For 3 of them there is no registration certificate, so certificates alone would miss them.
- The rule was replayed over the whole log. After the first sync and the mapping change it finds **11 new requests in 5 syncs within two days**. The volume is small. The mapping change alone would have caused 1 false alarm without the exception above.
- **The PID is requested under several names:** `urn:eudi:pid:de:1` (33 relying parties), `eu.europa.ec.eudi.pid.1` (10 as mdoc, 1 as SD-JWT), `urn:eudi:pid:1` (2) and `eu.europa.ec.eudi.pid.de.1` (1). One subscription must therefore accept several types.
- **The register contains typing errors:** one relying party requests `urn:eudi:pid:de:1"` with a quotation mark at the end. An exact comparison does not match it. The suggestions in the form show such variants, and the service does not correct them.

## Subscribing

### API

| Request | Purpose |
|---|---|
| `POST /x/subscriptions` | create |
| `POST /x/subscriptions/{id}/confirm` | confirm an e-mail subscription |
| `GET /x/subscriptions/{id}` | filter, state, last delivery and last error |
| `DELETE /x/subscriptions/{id}` | unsubscribe |
| `POST /x/subscriptions/{id}/unsubscribe` | one-click unsubscribe for mail programs (RFC 8058) |

Everything except creating needs a token. There are separate tokens for confirming, unsubscribing and managing a webhook.

```http
POST /x/subscriptions
Content-Type: application/json

{
  "channel": "webhook",
  "url": "https://example.com/hooks/eudi",
  "filter": { "credentialMeta": ["urn:eudi:pid:de:1", "eu.europa.ec.eudi.pid.1"] }
}
```

- The filter uses the names of the existing search: `identifier`, `credentialMeta` and optionally `credentialFormat`. At least one of the first two is required. `credentialMeta` takes up to 20 types, and one match is enough.
- `identifier` is the `wrpId` or any other registered identifier, such as the trade-register number. This makes it possible to wait for a party that is **not registered yet**.
- A type nobody requests yet is accepted. The answer and the confirmation mail say how many relying parties request it today, so a typing error is noticed.
- A subscription starts at the time it is confirmed. Earlier events are not sent.

### Webhook

1. The service sends a `verification` message with a random value to the URL.
2. The endpoint returns that value. Only then is the subscription active; otherwise the request fails and nothing is stored.
3. The answer contains the token for reading and deleting the subscription. It is shown once.

### E-mail (double opt-in)

1. The answer is always the same (`202`), whether or not the address is already known.
2. The confirmation mail has a link to a page in `/ui`. Only the button on that page confirms, because mail scanners open links on their own.
3. Without confirmation the address is deleted after 48 hours.
4. The token is only ever sent to the mailbox, never returned to whoever filled in the form.
5. Every mail has an unsubscribe link and the headers `List-Unsubscribe` and `List-Unsubscribe-Post`. Unsubscribing deletes the entry at once.

### Page for people

`/ui` gets a "Notify me" button on the page of each relying party and next to each requested type, plus a form with the known types as suggestions. The pages for confirming and unsubscribing are there too.

## Messages

One message per subscription and sync, with everything that matched. A webhook receives:

```json
{
  "type": "attestation_requested",
  "subscription_id": "5b0c…",
  "url": "https://example.com/hooks/eudi",
  "sent_at": "2026-12-24T06:00:12Z",
  "log_id": "…",
  "log_epoch": 1,
  "matches": [
    {
      "id": "0f3c…",
      "wrp_id": "DP:DE-…",
      "name": "Example GmbH",
      "wrp_status": "active",
      "new_wrp": true,
      "credential": { "format": "dc+sd-jwt", "type": "urn:eudi:pid:de:1" },
      "intended_uses": [
        {
          "intended_use_id": "…",
          "purpose": [{ "lang": "en", "content": "…" }],
          "claims": ["given_name", "age_equal_or_over.18"],
          "certificate_backed": true
        }
      ],
      "event_id": "…",
      "sequence_number": "302",
      "links": { "wrp": "https://registrar.eudi-wallet.dev/wrp/…", "ui": "https://registrar.eudi-wallet.dev/ui#/wrp/…" }
    }
  ],
  "x_mirror": { "unofficial": true }
}
```

- `id` is the same for the same fact every time. Delivery is **at least once**, so receivers use it to drop duplicates.
- `event_id` leads to the signed event in the log, so a receiver can check the statement with the existing verification helper.
- **Signature:** the header `X-Api4rpri-Signature` carries a detached JWS over the exact body, made with the existing signing key. No secret per subscriber has to be stored, and receivers that do not need it can ignore it. The subscription's `url` is in the body, so a message cannot be passed on to someone else as if it were meant for them.
- Mails contain the same facts as text and simple HTML, with the mirror notice and no tracking. Long lists are cut after 50 entries, with a link to the rest.

## Delivery

```
hub → sync → event log (committed) → detect → match filters → webhook / SMTP
```

- Notifications start only after the events are committed, so all sync guards apply first. This matters because a sent mail cannot be taken back either.
- Each subscription stores the last sequence number delivered to it. Everything after that is still to be sent, so there is no separate queue, and a restart continues where it stopped.
- A failed delivery is retried after 1, 5 and 30 minutes, then 2, 6 and every 12 hours. After 7 days the subscription is paused, and 30 days later deleted.
- A slow receiver never delays the sync or the API.
- Limit of the first version: mails that bounce later are not detected, because that needs a mailbox the service can read.

## Security

| Risk | Measure |
|---|---|
| A webhook URL points into the server's own network. The container shares the network `root_tr` with other services | Only `https` on port 443, no redirects. Private, loopback, link-local and similar addresses are refused, checked on the address actually connected to, at every delivery |
| The form is used to flood someone with mail or requests | At most 3 confirmation mails per address and day, a limit per target host, a total limit on subscriptions, and a limit per client address in the service |
| The form is used to send text of one's own to others | The confirmation mail repeats the filter only if its values are in the register |
| Someone manages a subscription that is not theirs | Tokens are derived from the subscription and a server secret, compared in constant time, and never written to the log output |
| Another website subscribes its visitors | CORS stays limited to `GET`/`HEAD`, and creating requires `application/json` |
| The register data contains HTML or line breaks that end up in a mail | Names and purposes are escaped, and line breaks are removed from subjects |

## Personal data

- Stored: address, filter, time of confirmation, delivery state. Nothing about opened mails or clicks.
- Subscriptions never appear in the event log, in the export or in signed statements. `/status` shows only counts.
- **The current backup does not fit.** It copies the whole data volume and keeps monthly copies for 12 months. An address would survive there long after unsubscribing, and a restore would bring it back. Subscriptions therefore go into **their own volume** (`/notify`) that this backup leaves out. If that volume is lost, people have to subscribe again; the event log is not affected.
- Operating this publicly needs a privacy notice and a contract with the mail provider. The service refuses to enable e-mail without `PRIVACY_NOTICE_URL`, and the form and every mail link to it. Its content is the operator's task and not part of this proposal.

## Implementation

| Part | Change |
|---|---|
| `src/notify/` (new) | detection, subscription store (JSON, replaced atomically like the other state files), webhook sender, mail sender, delivery |
| `src/bootstrap.ts` | the read-only rule gets one exception for `/x/subscriptions`, active only if the feature is on |
| `src/sync/sync.service.ts` | marks syncs that must not notify |
| `src/api/` | new controller, `x_extensions`, OpenAPI description, counts in `/status` |
| `assets/ui.html` | buttons, form, pages for confirming and unsubscribing |
| `deploy/`, `Dockerfile`, compose | second volume, new settings |
| `README.md` | replaces "There are no webhooks" |
| Dependencies | Official NestJS packages where they fit, see below |

Packages:

| Package | For | Step |
|---|---|---|
| `class-validator`, `class-transformer` | Nest's `ValidationPipe`: one filter class for the feed and for subscriptions | 1 |
| `@nestjs/event-emitter` | tells the delivery about new events, in place of the listeners in `EventLogService` | 2 |
| `@nestjs/schedule` | retries, deleting unconfirmed and paused subscriptions | 2 |
| `@nestjs/throttler` | limits per client address | 2 |
| `@nestjs/mail` (no dependencies of its own) | SMTP, escaped HTML mails, in-memory transport for tests | 3 |

Webhooks are sent with Node's `https` and not with `@nestjs/axios`, because the address has to be checked on the connection itself.

New settings:

| Variable | Default | Meaning |
|---|---|---|
| `NOTIFICATIONS_ENABLED` | `false` | turns on `/x/subscriptions` |
| `NOTIFY_DATA_DIR` | `/notify` | subscriptions and the token secret |
| `SMTP_URL`, `MAIL_FROM` | – | mail relay; without them only webhooks are offered |
| `PRIVACY_NOTICE_URL` | – | required for e-mail |
| `MAX_SUBSCRIPTIONS` | `1000` | total limit |

### Steps

Each step can be merged and used on its own.

1. **Detection and a filtered feed (done).** `GET /x/attestation-requests.atom?identifier=…&credentialMeta=…` lists the matches. This already serves anyone with a feed reader, stores no personal data, and shows on real data whether the rule for "new" is right.
2. **Webhooks (done)**, including the subscription API and the address checks.
3. **E-mail (done)**, including confirmation, unsubscribing and the pages in `/ui`.

### Tests

`test/notify.mjs` and `test/subscriptions.mjs`, run in CI like the others, with a fake hub, a fake receiver and a fake SMTP server:

- no notification for renewals, the first sync or a mapping change
- one notification for a new type, a new relying party, and a party awaited by its trade-register number
- a kill during delivery loses nothing, and duplicates keep their `id`
- private addresses are refused, also when the DNS answer changes between the check and the connection
- opening the confirmation link does not confirm, and unsubscribing removes the address from disk

## Alternatives considered

| Alternative | Why not |
|---|---|
| Point people to the event stream or feed that exist | Clients would have to decode certificates and compare states themselves, and nobody gets a mail. Step 1 covers part of this |
| A separate notification service that reads `/x/events/stream` | Keeps the register process strictly read-only and is the cleaner separation, but means a second container and a second derivation of the register state. The code in `src/notify/` stays separate enough to split off later |
| A hosted notification or newsletter service | Addresses and interests of the subscribers would go to another party |
| HMAC signatures with a shared secret | Common, but every secret has to be stored, and the service already has a key that receivers can check |

## Not included

- Subscriptions for revocations, status changes or attestation **issuers** (`providesAttestations`). The design leaves room for further message types.
- User accounts. The token is the only way to manage a subscription.
- Chat integrations. Webhooks cover tools that accept any JSON.

## Decisions

1. **Uses without a certificate:** the hub's own list also triggers a notification, marked with `certificate_backed: false`.
2. **Same process**, off by default.
3. **More claims of a known type** are not reported in the first version.
4. **Mail relay and sender address: still open.** The code works with any SMTP server; provider and domain are settings. SPF, DKIM and DMARC have to be set up for the domain.
5. **Backup:** subscriptions are not backed up. If the server is lost, people subscribe again.
