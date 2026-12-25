# EUDI Hub Monitor

A site to search the [EUDI Hub transparency register](https://api.eudi-hub.gov.de/transparency/v1/wallet-relying-parties)
and see what it says in aggregate: who requests or issues which credentials, which fields they ask for, why,
and what is asked for together.

Not an official EUDI Hub service. The API lists the live register only, never the sandbox
([API documentation](https://eudi-hub.gov.de/api/docs)).

## How it works

```
EUDI Hub  →  service (this repository)   →  /api/*  →  pages in the browser
             reads the register, keeps                 ask for what they show
             its history, does the analysis
```

| Part | Where | What it does |
| --- | --- | --- |
| Service | [the rest of this repository](../README.md), <https://registrar.eudi-wallet.dev> | Reads the register, records every change and offers search and statistics as JSON under `/x`. |
| Contract | [`../src/analysis/contract.ts`](../src/analysis/contract.ts) | The shapes of those answers. `src/lib/contract.ts` takes them from there. |
| Site | [`../src/monitor/site.ts`](../src/monitor/site.ts) | Serves the built pages on the host name of `MONITOR_URL`, and there `/api/<path>` with the answer of `/x/<path>`. |
| API client | `src/lib/api.ts` | One typed method per resource; keeps answers for a minute, so that a language switch or the back button needs no request. |
| Vocabulary | `src/lib/vocabulary.ts` | Names for the ids in the answers, in English and German, from `/x/vocabulary`. |
| Pages | `src/pages/*`, `src/ui/*` | Hash-routed. Each page loads its answer and draws it; long lists come in parts. |

The browser computes no statistics, and no page loads data that grows without limit with the register.

### Serving it

The built site is part of the service's image, so the pages and the answers they read always have the same version. The service
reads the files when it starts. Files under `/assets` have a hash in their names and stay in the browser's cache; all
others are asked for again every time. The security headers are in `src/monitor/site.ts`.

On the host name of the site there is under `/api` what the pages use, and nothing else of the service: the resources of the
contract, the CSV download, the feed of new requests and, while notifications are turned on, the subscriptions.

While a new version starts, only the proxy answers for some seconds. The API client then tries again up to three times,
and once more when there is no answer at all, and `public/reload.js` reloads a page whose script or stylesheet did not arrive. When the server is down, so is the site.

The page says so when the register data is more than a day old.

### Where the rules are

What belongs to one credential, which field names mean the same, plain field names, purpose categories and the
data quality checks are rules of the service ([`../src/analysis`](../src/analysis)). The data quality page shows them, so readers
can check what was merged. Nothing has to change here when they do.

### Notifications

The page "Notifications" (`src/pages/notify.ts`) subscribes an email address or a webhook to new requests. It is the only part of
the site that sends something. "Notify me" on other pages opens it filled in and is shown only while notifications are turned on
in the service; without them the page has just the feed. The links in mails lead to `#/confirm/…` and `#/unsubscribe/…`,
which act only when the button is pressed, and `#/webhook` checks or deletes a webhook.

The addresses of the feed and the CSV download come with the vocabulary.

### Privacy notice

`src/pages/privacy.ts` is the privacy notice (`#/privacy`) in both languages. It describes what the service does with personal
data, so a change in `../src/notify` or a new request to another host may need a change there. Name, address, providers and
retention periods are settings of the service ([main README](../README.md#privacy-notice)); without them there is no notice and no link to it.

### Old snapshots

`data/snapshots` holds the register as the monitor crawled it itself from 2026-12-20 to 2026-12-24. It is an archive:
nothing reads it any more. The history now comes from the service's event log.

## Run it

In this folder (`monitor/`):

```bash
npm install
npm run dev          # Vite, with /api taken from the public service
npm test             # unit tests
npm run build        # type check, then the static site in dist/
npm run preview      # serves dist/, with /api as in dev
```

Node 24 or later is needed. `MIRROR_URL` points `dev` and `preview` to another instance of the service, e.g.
`MIRROR_URL=http://localhost:3486 npm run dev` with one that runs on your machine.

To see it as it is deployed, build both and start the service in the folder above:

```bash
PORT=3486 PUBLIC_BASE_URL=http://localhost:3486 MONITOR_URL=http://monitor.localhost:3486 npm start
```

Then open <http://monitor.localhost:3486>. `node test/site.mjs` there checks how the site is served.

## Deploy

The site runs at <https://monitor.eudi-wallet.dev>, from the same container as the service: see
[Deployment](../README.md#deployment-rootless-podman--quadlet-behind-traefik). `.github/workflows/image.yml` tests and builds both.
New register data needs no deploy.

A browser can have a page of the version before open. So a change of the contract that breaks readers still raises `API_VERSION` in
`../src/analysis/analysis.service.ts` and in `src/lib/api-common.ts`, and an addition this site needs raises `API_REVISION` in both.
A page that gets another version, or an older revision, says that the register could not be loaded.
