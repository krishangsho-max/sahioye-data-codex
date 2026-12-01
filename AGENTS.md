# Sahioye data submissions

## G1 data PRs
- Submit Format v1 cycle JSON under `cycles/`, with one cycle per file. Set `source_type` to `competitor` or `official` and use its URL-host allowlist.
- Use ISO dates and keep application end on or after application start. Fees must be 0–5,000 rupees and vacancies 0–200,000.
- Keep an existing verified value when a competitor disagrees. Record the conflict and let the check pass. Hold official changes to verified vacancies of at least 50% or verified dates of at least 60 days for a `review_hold` task.
- See [the cycle format](docs/format.md) for the schema and check commands.

- **A1 (verification).** Set `verified: true` only when the source is official and its URL matches the board's `siteRule` in `app/lib/data/model.ts`. Publish valid competitor data with `verified: false`. The UI shows no “unverified” badge. Never invent a date, fee, vacancy or URL. Use `not_announced` or `missing` for a missing value.

The current cycle format and checks are in docs/format.md. Submit data changes in a branch and PR.
