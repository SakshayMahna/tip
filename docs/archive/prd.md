# PRD — Transaction Intelligence (v0.1, draft)

> Living document. Sections marked **[OPEN]** are awaiting discussion.

## 1. Problem
Individuals in India who claim employer reimbursements must find, for each expense, the merchant invoice (usually in email) and often proof of payment (bank/UPI/card record). These live in different systems, are found by hand, and are assembled manually.

Longer-term vision: a personal financial AI that understands a person's whole financial life. This product is the first step toward it.

## 2. Target user (initial)
- Salaried individual in India, iPhone user, Gmail as primary inbox.
- Regularly incurs reimbursable expenses (food, cabs, travel).
- **[OPEN]** Validate: does their employer require *payment proof* in addition to the invoice? This sets how much reconciliation matters for the MVP.

## 3. Core jobs-to-be-done
1. "Show me every expense, with its invoice and proof of payment, without me hunting."
2. "Tell me which expenses are missing an invoice or proof of payment."
3. "Give me a reimbursement pack for these expenses / this month."

## 4. MVP scope (proposed, see roadmap)
- Gmail connection (read-only), with backfill and incremental sync.
- Merchants: Zomato, Uber. Banks/cards: the founder's own 1–2 banks and 1 credit card.
- Statement import (CSV/XLS first, PDF second) for the same bank.
- Unified transaction list and detail view, with linked documents.
- Matching of invoices to payments, with confidence levels and a manual review queue.
- Reimbursement export (ZIP + merged PDF; summary marked as system-generated; originals untouched).

## 5. Explicit non-goals (MVP)
Account Aggregator, SMS ingestion, Google Pay import (a research spike only), analytics/insights, AI chat, Android, multi-currency, reimbursement policy engine, multi-user/teams.

## 6. Product invariants
- Original documents are immutable and kept byte-for-byte (content hash recorded).
- A payment is never marked *verified* on amount match alone.
- Every derived field can be traced to its source artifact (provenance).
- Generated artefacts are clearly marked as system-generated.
- The user can delete all their data and revoke every connection.

## 7. Open questions
- [ ] Payment-proof requirement (user interviews, 5–10 people).
- [ ] Which banks/cards send email alerts for UPI debits (vs SMS only)?
- [ ] Will target users grant full Gmail read access? Is email forwarding an acceptable alternative?
- [ ] Is iOS-first right for MVP, or is a web review console needed first?
