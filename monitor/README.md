# EUDI Hub Monitor

A site to search the [EUDI Hub transparency register](https://api.eudi-hub.gov.de/transparency/v1/wallet-relying-parties)
and see what it says in aggregate: who requests or issues which credentials, which fields they ask for, why,
and what is asked for together.

Not an official EUDI Hub service. The API lists the live register only, never the sandbox
([API documentation](https://eudi-hub.gov.de/api/docs)).

## How it works

```
EUDI Hub  →  mirror (this repository)    →  Worker /api/*  →  pages in the browser
             reads the register, keeps       caches            ask for what they show
             its history, does the analysis
```

| Part | Where | What it does |
| --- | --- | --- |
| Mirror | [the rest of this repository](../README.md), <https://registrar.eudi-wallet.dev> | Reads the register, records every change and offers search and statistics as JSON under `/x`. |
| Contract | [`../src/analysis/contract.ts`](../src/analysis/contract.ts) | The shapes of those answers. `src/lib/contract.ts` takes them from there. |
| Worker | `worker/index.ts` | Answers `/api/<path>` from the mirror's `/x/<path>`, with a cache. |
| API client | `src/lib/api.ts` | One typed method per resource; keeps answers for a minute, so that a language switch or the back button needs no request. |
| Vocabulary | `src/lib/vocabulary.ts` | Names for the ids in the answers, in English and German, from `/x/vocabulary`. |
| Pages | `src/pages/*`, `src/ui/*` | Hash-routed. Each page loads its answer and draws it; long lists come in parts. |

The browser computes no statistics, and no page loads data that grows without limit with the register.

### The Worker and its cache

The site is static files. The Worker runs for `/api/*` only. It passes on the resources and parameters of the
contract and nothing else, and sends nothing about the visitor to the mirror.

| Age of the stored answer | What happens |
| --- | --- |
| up to 1 minute | served as it is; from 5 seconds on also renewed in the background when the browser asks for a fresh answer |
| up to 1 hour | served at once, renewed in the background |
| older | the mirror is asked and waited for, 8 seconds at most |
| up to 7 days, when the mirror fails | the last good answer, with `x-stale: 1` and its age in `x-data-age`; the page says so |

The page also says so when the mirror answers but its data is more than a day old.

Without a stored answer a failure is a 502 or 504 with `{ error, message }`. The cache is Cloudflare's Cache API:
each data centre has its own, and on `workers.dev` and in previews it does nothing.

### Where the rules are

What belongs to one credential, which field names mean the same, plain field names, purpose categories and the
data quality checks are rules of the mirror ([`../src/analysis`](../src/analysis)). The data quality page shows them, so readers
can check what was merged. Nothing has to change here when they do.

### Links to the mirror

"Notify me", the feeds and the CSV download lead to the mirror itself; their addresses come with the vocabulary.
"Notify me" is shown only while notifications are turned on there.

### Old snapshots

`data/snapshots` holds the register as the monitor crawled it itself from 2026-12-20 to 2026-12-24. It is an archive:
nothing reads it any more. The history now comes from the mirror's event log.

## Run it

In this folder (`monitor/`):

```bash
npm install
npm run dev          # Vite, with /api taken from the public mirror
npm test             # unit tests
npm run build        # type check, then the static site in dist/
npm run preview      # serves dist/, with /api as in dev
```

Node 24 or later is needed. `MIRROR_URL` points `dev` and `preview` to another mirror, e.g.
`MIRROR_URL=http://localhost:3486 npm run dev` with one that runs on your machine. Both leave out the Worker; to run it as well:
`npm run build && npx wrangler dev --var MIRROR_URL:http://localhost:3486`.

## Deploy

The site runs at <https://monitor.eudi-wallet.dev> as a Cloudflare Worker with static assets (`wrangler.jsonc`).
`public/_headers` sets the security headers of the files; caching them is left to Cloudflare's default, so
browsers revalidate.

`.github/workflows/monitor.yml` tests and builds pull requests, and deploys on every push to `main` that changes this folder or the contract, or by hand. New data needs no deploy.

**The mirror goes first.** The image and this site are deployed separately, also when one change has both. When the contract changes, update the mirror on the server first, then run the workflow again if it stopped. A change that breaks readers
raises `apiVersion` in the mirror and `API_VERSION` in `src/lib/api-common.ts`; an addition this site needs raises `apiRevision` and `API_REVISION`. The workflow asks the mirror for `/x/vocabulary` and stops
when it does not have the version and at least the revision the site needs. A page that gets another version, or an older revision, says that the register could not be loaded.

The workflow uses the environment `production` and needs two secrets:

| Secret | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | API token with "Workers Scripts: Edit" on the account and "Workers Routes: Edit" on the `eudi-wallet.dev` zone |
| `CLOUDFLARE_ACCOUNT_ID` | The Cloudflare account that holds the `eudi-wallet.dev` zone |

To deploy from your machine: `npx wrangler login`, then `npm run deploy`. That skips the check of the mirror.
