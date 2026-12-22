# EUDI Hub Monitor

Crawls the [EUDI Hub transparency API](https://api.eudi-hub.gov.de/transparency/v1/wallet-relying-parties)
every night, keeps every crawl, and serves a static site to search the register and see what it says
in aggregate: who requests or issues which credentials, which fields they ask for, why, and what is asked
for together.

Not an official EUDI Hub service. The API lists the live register only, never the sandbox
([API documentation](https://eudi-hub.gov.de/api/docs)).

## Run it

```bash
npm install
npm run crawl        # stores data/snapshots/<sync date>.json
npm run dev          # builds public/data/register.json and starts Vite
```

`npm run build` writes the static site to `dist/`. `npm test` runs the unit tests of the normalisation.
Node 24 or later is needed: the scripts are TypeScript run by Node directly.

## How it works

| Step | File | Output |
| --- | --- | --- |
| Crawl | `scripts/crawl.ts` | `data/snapshots/YYYY-MM-DD.json`, one per register sync. Certificate bodies are replaced by their SHA-256. |
| Normalise | `src/lib/normalize.ts`, `src/lib/aliases.ts` | Credential types grouped into families, field names mapped across formats, broken field paths repaired. |
| Count | `src/lib/fields.ts` | Plain field names in English and German; a whole entry such as `address` counts as its parts, several age thresholds count as one field. |
| Analyse | `scripts/build-data.ts` | `public/data/register.json`: the latest register, events (register dates + differences between snapshots), data quality findings. |
| View | `src/pages/*` | Hash-routed static pages; all statistics are computed in the browser from `register.json`. |

The register has no history of its own. Removals and status changes are only visible from the day the
nightly crawl started, so keep the snapshots in git.

### Keeping the grouping current

New credential types show up as their own family until they are added to `FAMILIES` in
`src/lib/aliases.ts`. Field names that mean the same go into `CLAIM_ALIASES`. The data quality page lists
both mappings, so readers can check what was merged.

Plain field names (`LABELS`) and the parts of whole entries (`CLAIM_PARENTS`) are in `src/lib/fields.ts`.
A field without a plain name is shown under its registered path. Statistics about what is asked together
count parties, not intended uses, so a party that registers the same request several times counts once.

Purpose categories (`src/lib/categories.ts`) come from keywords in the German and English purpose texts.
They sort; they do not judge.

## Deploy

The site runs at <https://monitor.eudi-wallet.dev> as a Cloudflare Worker that serves only the
static files in `dist/` (`wrangler.jsonc`); it runs no code of its own. `public/_headers` sets the
security headers; caching is left to Cloudflare's default, so browsers revalidate.

`.github/workflows/crawl-and-deploy.yml` crawls at 00:00 UTC, commits a new snapshot when the register
changed, then builds and deploys with `wrangler deploy`. A push to `main` deploys without crawling.
The workflow needs two repository secrets:

| Secret | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | API token with "Workers Scripts: Edit" on the account and "Workers Routes: Edit" on the `eudi-wallet.dev` zone |
| `CLOUDFLARE_ACCOUNT_ID` | The Cloudflare account that holds the `eudi-wallet.dev` zone |

The first deploy creates the Worker `eudi-hub-monitor` and the DNS record for `monitor.eudi-wallet.dev`.
To deploy from your machine: `npx wrangler login`, then `npm run deploy`.
