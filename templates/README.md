# Templates

A **template** describes one *kind* of email from one merchant: how to recognise it, what to extract, how to check the result, and which documents it carries.

| Part | Question | Output |
|---|---|---|
| 1. Recognise | Is this email of this kind? | match / no match |
| 2. Extract | Which fields, from where? | a receipt record |
| 3. Validate | How do we know the extraction is right? | ✓ validated / ⚠ needs review |
| 4. Documents | Which files are the invoice/receipt, in which role? | document list |

## Available

| Template | Merchant | Category | Status |
|---|---|---|---|
| [zomato-order](zomato-order/spec.md) | Zomato | Food | Draft, happy path |
| [uber-trip](uber-trip/spec.md) | Uber | Transport | Draft, happy path |
| [swiggy-order](swiggy-order/spec.md) | Swiggy | Food | Draft, happy path |

## Folder layout

```
templates/<merchant>-<kind>/
  spec.md          what the template does (the four parts above)
  template.js      the code: { id, merchant, category, gmailQuery, brand, match(email), extract(email) }
  expected.json    expected output for each sample, keyed by file name  (private, gitignored)
  samples/                                                             (private, gitignored)
    receipt-*.eml       redacted emails that MUST match
    not-receipt-*.eml   redacted emails from the same sender domain that must NOT match
```

## Adding a template

1. **Collect samples.** In Gmail on a computer: open the email → ⋮ → *Download message*. Get 2–3 receipts and 1–2 non-receipts (promos) from the same merchant.
2. **Redact them.** Put your real values in `tools/redact.local.json` (copy `tools/redact.example.json`; the file is gitignored), then:
   ```
   python tools/redact.py ~/Downloads/receipt.eml templates/<name>/samples/receipt-<label>.eml
   ```
   The tool refuses to write output if any term from `leak_check` survives.
   Samples and `expected.json` are **gitignored even after redaction**: they still show real orders, trips, places and times. Never publish them.
3. **Write `spec.md`.** Copy an existing spec; fill in the four parts.
4. **Write `expected.json`.** One entry per sample, written by hand.
5. **Implement.** Write `template.js` (copy an existing one) and add it to [`index.js`](index.js).
   `extract()` must also return `purchase_at`, `amount_paise`, `title`, `subtitle`, `status` and `problems`, which the UI uses.
   `brand` sets the logo tile (`tile`, `ink`, `wordmark`, `italic`) and the chart colours (`chart`, `chartDark`).
   Brand logos are drawn as text tiles, not copied logo files. Check a new chart colour stays distinguishable from the
   existing ones, including for colour-blind users.
6. **Test.** `node test/run.mjs`. Every sample must pass. Expected fields the code doesn't produce yet show as *pending*.

## Conventions

- Money in **integer paise** (₹318.40 → `31840`), never floats.
- Timestamps stored in UTC (ISO 8601), displayed in IST.
- Recognition prefers **headers** (sender address, DKIM verdict, absence of `List-Unsubscribe`) over body text: marketing mail is often images, and contains ₹ amounts that must not become receipts.
- **Extract only what's used.** Addresses and other personal details stay in the documents.
- Original documents are never modified.
