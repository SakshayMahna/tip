# ADR-004: Email sync model

- Status: **Accepted** (2026-12-06)
- Deciders: founder, Claude

## Context
v0 reads Zomato and Uber receipts from Gmail. Options were manual refresh, background polling, and push (Gmail Pub/Sub). The product is phone-first. iOS controls when background work runs, and Gmail push needs a server. Reimbursement needs completeness at claim time, not real-time updates.

## Decision
1. **Manual refresh.** Default: "since last successful sync" (with a small overlap). A period picker is available for the first run and for re-checking a month.
2. **Idempotent.** Gmail message ID is the processing key; re-syncing any period never creates duplicates.
3. **Purchase date, not email date.** Fetch the requested period ± 2 days, then filter by the purchase date extracted from the receipt.
4. **Exact timestamps in Gmail queries** (`after:<epoch>`), not dates. Gmail interprets dates in Pacific time.
5. **Mirror Gmail.** On refresh, stored messages in the refreshed window that are no longer in Gmail (deleted or in Trash) are removed along with their purchases and documents.
6. **Minimise.** Emails from the merchant domains that match no template are recorded by ID only (so they aren't re-fetched); their content is not stored.

## Consequences
- Freshness depends on the user tapping refresh. Later: refresh automatically when the app opens.
- A deletion outside the refreshed window is not noticed until that window is refreshed.
- Exports already shared with an employer are unaffected by later deletions.
- Revisit if a server-side component is introduced (push becomes possible).
