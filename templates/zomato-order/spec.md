# Template `zomato.order` v1: Zomato delivered food order

- Status: **v1 implemented** for the email body and attachment names (happy path). Fields from PDF text (`ordered_at`, `items`, invoice numbers and totals) and check V1 are pending (they need pdf.js). Until then `purchase_at` = email time − delivery minutes.
- Samples: `samples/` (**private**: made from real emails, kept on the maintainer's machine and never published): `receipt-*.eml` must match, `not-receipt-*.eml` must not
- Expected outputs: `expected.json` (private, next to the samples)
- Category: **Food**

## 1. Recognise

All of these must hold:

| # | Rule | Sample value |
|---|---|---|
| R1 | From address is exactly `noreply@zomato.com` | `Zomato Order <noreply@zomato.com>` |
| R2 | `Authentication-Results` contains `dkim=pass` for a domain that is `zomato.com` or ends in `.zomato.com` | `dkim=pass header.i=@zomato.com` |
| R3 | No `List-Unsubscribe` header (the marker of bulk marketing mail) | absent |
| R4 | Subject matches `^Your Zomato order from (?P<restaurant>.+)$` | `Your Zomato order from Sample Kitchen` |
| R5 | At least one PDF attachment named `Order_Invoice<order_id>.pdf` | present |

Negative samples (must **not** match): marketing mail from `noreply@mailers.zomato.com` (it fails R1 and R3): `not-receipt-promo-*.eml`.

## 2. Extract

### From the email body (HTML → text)

| Field | Source | Example |
|---|---|---|
| `order_id` | text after `ORDER ID:` (10 digits) | `1000000001` |
| `restaurant_name` | subject (R4) | `Sample Kitchen` |
| `total_paid_paise` | `Total paid - ₹318.40` | `31840` |
| `delivery_minutes` | `delivered in just N minutes` | `25` |
| `email_received_at` | `Date` header | `2026-03-03T14:02:11Z` |

### From `Order_ID_<id>.pdf` (Summary and Receipt)

| Field | Source | Example |
|---|---|---|
| `ordered_at` | `Order Time: 03 March 2026, 07:07 PM` (IST) | `2026-03-03T13:37:00Z` |
| `items[]` | Item / Quantity / Unit Price / Total Price table | `Paneer Wrap × 2 @ ₹149` |
| `discounts[]` | lines in parentheses, e.g. `Coupon - (SAVE40) (₹40)`, `Free Delivery with Gold (₹35)` | informational |

### From `Order_Invoice<id>.pdf` (restaurant tax invoice, issued by Eternal on the restaurant's behalf)

| Field | Source | Example |
|---|---|---|
| `restaurant_legal_entity` | `Legal Entity Name:` | `SAMPLE FOODS PRIVATE LIMITED` |
| `restaurant_gstin` | `Restaurant GSTIN:` | `29AAAAA0000A1Z5` |
| `restaurant_invoice_no` | `Invoice No.:` | `26SAMPLE00000001` |
| `restaurant_invoice_total_paise` | `Amount of INR 297.15 settled digitally against Order ID …` | `29715` |

### From `User_Charge_Invoice<id>.pdf` (Eternal platform-fee invoice)

| Field | Source | Example |
|---|---|---|
| `platform_invoice_no` | `Invoice No:` | `Z27SAMPLE0000001` |
| `platform_invoice_total_paise` | `Amount of ₹21.25 settled through digital mode…` | `2125` |

### Derived

| Field | Rule |
|---|---|
| `purchase_at` | `ordered_at` (fallback: `email_received_at` − `delivery_minutes`) |
| `payment_method` | `digital_unknown`: the invoices say "settled digitally" but never name the instrument |
| `merchant` | `Zomato` (legal: Eternal Limited, formerly Zomato Limited; bank narrations may show either) |

## 3. Validate

| # | Check | On failure |
|---|---|---|
| V1 | `restaurant_invoice_total + platform_invoice_total (+ any other invoice) == total_paid` | ⚠ needs review |
| V2 | The same `order_id` appears in the body, in all attachment filenames, and in each invoice's "against Order ID" line | ⚠ needs review |
| V3 | R2 (DKIM) passed | not recognised |
| V4 | Invoice dates equal the IST date of `ordered_at` | ⚠ needs review |

Evidence from the samples: V1 held exactly, to the paisa, for every order collected.

## 4. Documents (reimbursement pack)

| File | Role | In pack |
|---|---|---|
| `Order_Invoice<id>.pdf` | **Tax invoice** (restaurant, via Eternal) | Yes |
| `User_Charge_Invoice<id>.pdf` | **Tax invoice** (platform fee) | Yes |
| `Order_ID_<id>.pdf` | Supporting: order summary and receipt | Yes |
| Original email (`.eml`) | Source / provenance | Stored, not in the pack by default |

All attachments are stored and exported **byte-for-byte**. They are text PDFs (no OCR needed). Two different PDF generators were seen (Skia, Ghostscript), so extraction must not depend on layout quirks.

## Identity and deduplication
- Natural key: `(zomato, order_id)`. Message key: Gmail message ID.
- If two emails carry the same `order_id`, they attach to the same purchase.

## Edge cases (not in v1)
- **Paid delivery (no Gold):** Zomato's terms say a delivery-charge invoice may be issued (since 22 Sep 2025), possibly a 4th attachment. V1 already sums *all* invoices, so this should hold, but it is unverified.
- **Cancelled / refunded orders:** separate template; samples exist in the inbox.
- **Dining / District bookings, Blinkit:** out of scope.
