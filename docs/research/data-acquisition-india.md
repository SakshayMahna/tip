# Transaction data acquisition in India — inventory (v0.2)

Legend — Class: **OFF** official API · **AUTH** authorised/regulated integration · **MAN** manual export/upload · **USER** user-configured automation · **NO** unsupported / excluded.

## 0. The key point: UPI is a bank-account event, not an app event

Every UPI payment, whichever app started it (GPay, PhonePe, Paytm, CRED, BHIM, a bank app), is a debit on a **bank account** (or a RuPay credit card / credit line). Payment apps are front-ends. So "cover all UPI apps" mostly reduces to **"cover all of the user's bank accounts"**. App-level data is *enrichment* (payee display name, note, which app was used), except in the cases in §3 where it is the *only* record.

## 1. Source inventory

| # | Source | Class | What you get | Freshness | History | Consent / auth | Cost & complexity | iOS | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Bank alert emails (Gmail API) | OFF | Amount, time, account last-4; often payee VPA and RRN (varies by bank) | Near-real-time | Mailbox | Google OAuth; `gmail.readonly` is a restricted scope → CASA for server access; ≤100 test users before that | Per-bank parsers | N/A (server) | **Core. Real-time layer** |
| 1a | **RBI rule from 1 Jan 2027** | Regulatory | Banks must send **email alerts for all electronic banking transactions** where the customer has given an email (plus SMS above ₹500) | — | — | User must have an email registered with each bank | — | — | **Makes #1 universal.** Final text to verify on rbi.org.in |
| 2 | Bank statements (CSV/XLS/PDF; monthly e-statement emails) | MAN / via email | Full ledger: narration with UPI/RRN/VPA, running balance | Monthly / on demand | Years | User download; e-statement PDFs usually password-protected | Per-bank parsers | Files / share sheet | **Core. Completeness layer** (balance continuity proves nothing is missing) |
| 3 | Paytm UPI statement | MAN (+ email) | PDF or **Excel**, chosen date range / financial year; amounts, payee, bank account, timestamps; reportedly emailed to the registered address | On demand | Range / FY | In-app request | Low; Excel is easy to parse | Request in app → arrives in Gmail | Enrichment |
| 4 | PhonePe statement | MAN | PDF by month or FY from History → Download Statement; wallet statement by email (6 months) | On demand | Months / FY | In-app; verified email required | PDF parser | Same | Enrichment |
| 5 | Google Pay | MAN | In-app history covers **only GPay-initiated** payments; Google Takeout export, format undocumented | On demand | Account | Google account; **no public API** | Spike needed | Takeout via browser | Enrichment (spike) |
| 6 | NPCI **MyUPI** (upihelp.npci.org.in, BHIM; launched Sep 2026) | — | Cross-app UPI transaction view, mandates | — | — | No export or API found | — | — | **Watch only.** No scraping |
| 7 | Account Aggregator | AUTH | Structured account transactions (narration, refs, balances) for deposits; also cards/investments by FIP coverage | Periodic per consent | Consent-defined | **FIU must be regulated** (RBI/SEBI/IRDAI/PFRDA). Example: Fold (a PFM) says it is a SEBI-regulated entity using Finvu and CAMS as AAs. Unified AA fee model from Dec 2026 | Fees + compliance + licence | AA consent flow (web/app) | **Strategic.** Needs a regulatory route |
| 8 | Bank SMS — iOS | USER | Shortcuts "Message" automation (Run Immediately) posts matching SMS to our API | Real-time | None | User installs a shortcut | Low tech; setup friction; template drift | Yes (Shortcuts only) | Optional gap-filler (e.g. UPI Lite daily SMS) |
| 9 | Bank SMS — Android | — | READ_SMS limited to default SMS handlers; the "SMS-based money management" exception applies only to APKs published **before 1 Jan 2019** | — | — | — | — | — | **Not available to a new app.** (Corrects v0.1) |
| 10 | Credit card alerts & statements (incl. RuPay-on-UPI) | via email | Per-transaction alerts; monthly password-protected PDFs | Real-time / monthly | Mailbox | Gmail | Per-issuer parsers | N/A | Core |
| 11 | Bank / UPI app APIs, screen-scrapers, accessibility/automation readers, credential sharing, reverse-engineered app APIs | — | — | — | — | Breaks ToS/RBI guidance; Play/App Store policy | — | — | **NO** |
| 12 | Becoming a UPI app (TPAP) | AUTH | Only payments made *through our app* | — | — | NPCI + sponsor bank | Very high | — | **NO** (doesn't solve the problem) |

## 2. Layered acquisition strategy (proposed, see ADR-001)

1. **Real-time layer:** bank and card alert emails via Gmail (universal from Jan 2027 under the RBI rule).
2. **Completeness layer:** bank and card statements; balance continuity proves coverage; gaps are flagged.
3. **Enrichment layer:** UPI app statements (Paytm Excel, PhonePe PDF, GPay Takeout); several of these arrive by email.
4. **Gap-filler (opt-in):** iOS Shortcuts SMS capture.
5. **Strategic layer:** Account Aggregator, once a regulatory route is chosen.

## 3. Cases where the bank account is NOT enough

| Case | Bank sees | Where the detail lives |
|---|---|---|
| UPI Lite payments | Only load/top-up/unload | UPI app history/statement; one daily SMS from the issuing bank |
| RuPay credit card on UPI | Card account, not savings | Card alerts/statement |
| UPI credit line | Credit/loan account | Lender statement (verify) |
| Wallet (PPI) payments | Wallet top-ups | Wallet statement (e.g. PhonePe wallet by email) |
| UPI Circle (delegated) | Primary user's account | Primary's bank; secondary sees app history only |
| Failed/reversed payments | Debit + later credit reversal | Both; must be paired, not double-counted |

## 4. Verified facts and sources
- GPay history covers only GPay payments; the Takeout export exists; the UPI ID can be matched against the bank statement narration — Google Pay India help.
- Paytm UPI statement: PDF + Excel (Mar 2025) — Paytm blog.
- PhonePe statement download — PhonePe help.
- UPI Lite payments are not in the bank statement — PhonePe help, Google Pay help, NPCI booklet.
- RBI email-alert rule effective 1 Jan 2027 — secondary sources (Fyno, Scribd copy); **verify on rbi.org.in**.
- MyUPI cross-app view — BusinessToday, YourStory (Sep 2026).
- AA FIU must be regulated — RBI AA Master Directions; Fold says it is a SEBI-regulated entity — Fold help centre.
- Android SMS exception limited to pre-2019 APKs — Play Console help.

## 5. Phase 0 experiment: coverage audit
For one month and each of the founder's accounts: take the statement as ground truth; measure the % of UPI debits that also appear in (a) alert emails (and which fields: RRN? VPA?), (b) app statements, (c) SMS. Repeat in **Feb 2027** to measure the effect of the RBI rule.
