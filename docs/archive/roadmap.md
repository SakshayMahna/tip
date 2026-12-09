# Technical Roadmap (v0.1, draft)

> Proposed change from the original plan: build **vertical slices** (one merchant + one bank, end to end) instead of horizontal layers (all ingestion, then all matching). Matching is where the product proves its value, and building it early shows which extraction fields actually matter.

| Phase | Goal | Key deliverables | Exit criteria | Complexity |
|---|---|---|---|---|
| 0. Discovery | Validate the problem; build a ground-truth corpus | Real-email corpus (12 months, founder) labelled by hand; bank alert coverage matrix; 5–10 user interviews; ADR-001..003 accepted | Labelled set ≥ 200 artefacts; MVP boundary signed off | Low–Med |
| 1. Foundation + Slice A | Zomato + Bank X, end to end | Domain model & schema; Gmail OAuth (testing mode); backfill + incremental sync; extractors for Zomato & Bank X alerts; observation → event resolution; basic matcher; internal review console | ≥ 95% of labelled Zomato orders linked to the correct debit, zero false "verified" | Med–High |
| 2. Slice B + statements | Uber, credit card, statement import | Uber + card extractors; CSV/XLS statement import (PDF next); dedup across alert + statement | The same debit from alert + statement resolves to one event in 100% of labelled cases | Med |
| 3. iOS app + review UX | Daily usable product | SwiftUI list/detail/search/filters; missing-evidence views; review queue; share-sheet upload of screenshots/PDFs | Founder uses it daily for 4 weeks | Med |
| 4. Reimbursement | Export packs | Selection, evidence check, ZIP + merged PDF, document index, export history | A real claim submitted with a generated pack | Low–Med |
| 5. Breadth | More merchants/banks; optional channels | LLM-fallback extraction for long-tail merchants; Shortcuts SMS capture (opt-in); Google Pay Takeout import if the spike succeeds; CASA verification | 100 external testers onboarded | Med–High |
| 6. Financial intelligence | Analytics, recurring payments | Categorisation, recurring detection, cash flow | — | Med |
| 7. AI agent | NL queries over the ledger, alerts | Tool-using agent over a read-only ledger API | — | High |
| (Strategic) AA | Complete account coverage | Partner/TSP or regulated-entity route | Regulatory path decided | High (non-technical) |

Detailed per-phase goals/scope/risks/acceptance/exclusions will be written as each phase comes up for design.
