# ADR-001: Transaction data acquisition strategy

- Status: **Proposed** (awaiting discussion)
- Date: 2026-12-06
- Deciders: founder, Claude

## Context
Complete UPI coverage, across every UPI app, is a must-have feature. iOS gives no access to SMS or to other apps' data. No UPI app offers a public API for transaction history. Account Aggregator gives authoritative data but requires a regulated data recipient (FIU). Every UPI payment debits a bank account or credit instrument, apart from the cases listed in research §3.

New facts: RBI directions require banks to email alerts for **all** electronic banking transactions where an email is registered, effective 1 Jan 2027. NPCI's MyUPI offers a cross-app view but no export or API.

## Options considered
A. **App-level capture** (integrate each UPI app). Rejected: no APIs; would need scraping; never complete (UPI apps keep growing in number).
B. **Bank-level capture via email + statements, with app exports as enrichment.** No licence needed; works on iOS; universal from Jan 2027; parsers must be maintained.
C. **Account Aggregator first.** Best data quality, but blocked by the regulatory route; slow to start.
D. **SMS-first.** Not possible on iOS (except via Shortcuts); not available on Android to new apps.

## Decision (proposed)
Option **B now, designed so C plugs in later**:
- Real-time: bank/card alert emails. Completeness: statements, with a balance-continuity check. Enrichment: UPI app statements. Opt-in gap-filler: iOS Shortcuts SMS.
- Every source is a connector that produces *observations* in a common schema (see ADR-003), so AA is "one more connector".
- Regulatory route for AA (become an RIA vs partner) is decided separately before Phase 5.
- Excluded: scraping, accessibility/automation readers, credential sharing, reverse-engineered APIs.

## Consequences
- Coverage per account depends on the user having an email registered with each bank. Onboarding must check this.
- Before Jan 2027 coverage is partial; statements fill the gap.
- UPI Lite and wallet spending need app statements; we show "partially covered" honestly.
- Per-bank parser maintenance is an ongoing cost → template versioning + LLM fallback + drift alerts.
- Revisit when: the AA route is decided; NPCI exposes MyUPI data; the Phase 0 coverage audit results are in.
