# Overprint SG

A yearly "Wrapped" for Singapore news: the topics, overused headline phrases and rising themes in mainstream Singapore media, overall and per outlet.

Overprint SG measures **how much attention** topics and phrases get over time. It does not claim to show what any editor or outlet intended.

The collected data is published in [`foldaway/overprint-sg-data`](https://github.com/foldaway/overprint-sg-data). That repository's README has the data dictionary, the method notes and the data licence.

## What is collected

Headlines and standfirsts (the one-line summaries) only, no article bodies. The URL of each article is kept.

| Outlet | Feeds |
|---|---|
| CNA | Singapore, Business |
| The Straits Times | Singapore, Business |
| AsiaOne | Singapore |
| The Independent Singapore | Singapore |
| Mothership | Sitemap, plus the `<head>` of each new article |

Live blogs are skipped. Commentary, explainers, columns and lifestyle items are kept and tagged in the `format` field.

## How it works

```
apps/scraping-worker   Cloudflare Worker, cron every hour
  ├─ polls each feed, normalises items into records
  ├─ deduplicates by id (SHA-1 of the canonical URL) and merges sections
  ├─ stores records in D1 (overprint-staging)
  └─ GET /export?date=YYYY-MM-DD   bearer token, used by the daily job

overprint-sg-data      GitHub Actions, daily (scheduled 01:15 SGT)
  ├─ checks out this repository
  ├─ pnpm turbo run daily --filter=@overprint/pipeline
  │    └─ fetches the previous SGT day and upserts meta/{source}/{YYYY}/{MM}.jsonl
  └─ commits the changes
```

## Repository layout

| Path | Package | What it is |
|---|---|---|
| `apps/scraping-worker` | `@overprint/scraping-worker` | Cloudflare Worker: feed parsers, per-site rules (`src/sites/`), ingestion, `/export` |
| `apps/pipeline` | `@overprint/pipeline` | Python (uv) project: export fetch, JSONL writer, later the analysis |
| `apps/web` | `web` | Placeholder Vite app from the Turborepo starter. The website is not built yet. |
| `packages/schema` | `@overprint/schema` | `record.schema.json`, the single definition of a record, and generated TypeScript types |
| `packages/ui`, `packages/eslint-config`, `packages/typescript-config` | | Shared config and the starter UI package |

The Worker uses the generated types and the pipeline validates against the same JSON Schema, so the two sides cannot drift apart.

## Development

Requirements: Node.js 24.20+, pnpm 12 (installed from `packageManager`), and [uv](https://docs.astral.sh/uv/) with Python 3.12.

```sh
pnpm install
uv sync --directory apps/pipeline
pnpm turbo run lint test build
```

Run the Worker locally against a local D1 database:

```sh
cd apps/scraping-worker
pnpm exec wrangler d1 execute overprint-staging --local --file=./schema.sql
pnpm exec wrangler dev --test-scheduled --var EXPORT_TOKEN:localtest
curl "http://localhost:8787/__scheduled?cron=0+*+*+*+*"     # run one scrape
curl -H "Authorization: Bearer localtest" "http://localhost:8787/export?date=$(TZ=Asia/Singapore date +%F)"
```

Run `wrangler` from `apps/scraping-worker`, or with `pnpm --filter @overprint/scraping-worker exec wrangler …` from anywhere in the repository.

## Deployment

- **CI** (`.github/workflows/ci.yml`) runs lint, test and build on every pull request and on `main`.
- **Deploy Scraping Worker** (`.github/workflows/deploy-scraping-worker.yml`) deploys the Worker when `main` changes under `apps/scraping-worker/`, `packages/schema/` or `pnpm-lock.yaml`. It needs the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets.

The Worker reads these secrets (set with `wrangler secret put`):

| Secret | Required | Purpose |
|---|---|---|
| `EXPORT_TOKEN` | Yes | Bearer token for `/export`. The same value is set as a secret in `overprint-sg-data`. |
| `USER_AGENT_CONTACT` | Recommended | Contact address added to the User-Agent of every request |
| `ALERT_WEBHOOK_URL` | No | Webhook called when a source has no new records for 6 hours (12 for The Independent) |

The full setup, from creating the D1 database to the first daily run, is in the setup runbook in the [`overprint-sg-data` README](https://github.com/foldaway/overprint-sg-data#5-setup-runbook).

## Licence

Code: [MIT](./LICENSE). Data: see [`overprint-sg-data`](https://github.com/foldaway/overprint-sg-data).
