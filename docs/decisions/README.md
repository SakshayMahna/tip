# Architecture Decision Records

Format: one file per decision, `NNN-short-title.md`, using the template below.
Statuses: `Open` → `Proposed` → `Accepted` → (`Superseded by NNN`).

## Index

| # | Decision | Status |
|---|---|---|
| [001](001-transaction-acquisition-strategy.md) | Transaction data acquisition strategy (bank-level capture: alerts + statements + app exports; AA later) | Proposed |
| 002 | Data custody & processing location (server-side vs on-device; Gmail restricted-scope path) | Open |
| 003 | Core domain model: immutable source artifacts → observations → financial events → evidence links | Open |
| [004](004-email-sync-model.md) | Email sync: manual refresh, idempotent, purchase-date periods, mirror Gmail | Accepted |

Candidate later ADRs: client platform for MVP, backend stack, job queue, LLM provider & data-minimisation policy, encryption/key management, hosting region.

## Template

```markdown
# ADR-NNN: Title

- Status: Open | Proposed | Accepted | Superseded by ADR-XXX
- Date:
- Deciders:

## Context
What forces are at play (technical, regulatory, product)?

## Options considered
### Option A
Pros / cons.
### Option B
Pros / cons.

## Decision
What we chose.

## Consequences
What becomes easier, what becomes harder, what we must revisit and when.
```
