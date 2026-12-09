# Template `uber.trip` v1: Uber completed trip receipt

- Status: **v1 implemented** (happy path)
- Samples: `samples/` (**private**: made from real emails, kept on the maintainer's machine and never published): `receipt-*.eml` must match, `not-receipt-*.eml` must not
- Expected outputs: `expected.json` (private, next to the samples)
- Category: **Transport**

## 1. Recognise

| # | Rule | Sample value |
|---|---|---|
| R1 | From address is exactly `noreply@uber.com` | `Uber Receipts <noreply@uber.com>` |
| R2 | `dkim=pass` for `uber.com` or a domain ending in `.uber.com` (Uber uses several senders: `ibt.uber.com`, `mgt.uber.com`, `uber.com`) | `dkim=pass header.i=@ibt.uber.com` |
| R3 | No `List-Unsubscribe` header | absent |
| R4 | Subject matches `^Your (?P<weekday>\w+) (?P<daypart>morning\|afternoon\|evening\|night) trip with Uber$` | `Your Tuesday evening trip with Uber` |
| R5 | Body contains `Total` followed by a ₹ amount | `Total ₹412.50` |

Negative samples: marketing mail from `uber@uber.com` (fails R1 and R3) that contains ₹ amounts ("15% off up to ₹1,000"): `not-receipt-promo-*.eml`.

## 2. Extract (all from the email body; there are no attachments)

The HTML repeats the trip-route block (desktop and mobile layouts), so **remove duplicates**.

| Field | Source | Example |
|---|---|---|
| `requested_at` | header block `Mar 3, 2026` + `6:40 PM` (IST) | `2026-03-03T13:10:00Z` |
| `total_paise` | `Total ₹412.50` | `41250` |
| `fare_lines[]` | label/amount pairs between `Total` and `Payments` (vary per trip: Booking fee, Suggested fare, Toll, Wait Time …) | `[Booking fee 500, Suggested fare 36750, Toll 4000]` |
| `payment_label` | first line after `Payments` | `Cash` |
| `payment_amount_paise` | amount on the payment line | `41250` |
| `paid_at` | `3/3/26 7:35 PM` (M/D/YY, IST) | `2026-03-03T14:05:00Z` |
| `product` | line after `Trip details` | `Premier AC`, `Auto` |
| `distance_km`, `duration_min` | `14.20 kilometres, 48 minutes` (or `1 hours 5 minutes`) | `14.20`, `48` |
| `pickup_at`, `dropoff_at` | the two route times | `18:44`, `19:32` |
| `driver_first_name` | `You rode with RAVI` | `RAVI` |
| `driver_legal_name` | `Issued on behalf of RAVI SHARMA` (**optional**: absent for Auto rides) | `RAVI SHARMA` |
| `license_plate` | after `License Plate:` | `DL01AB1234` |

Pickup and drop-off **addresses are not extracted** into fields (they reveal location history). They remain in the stored receipt.

### Derived

| Field | Rule |
|---|---|
| `purchase_at` | `requested_at` |
| `payment_method` | `payment_label == "Cash"` → **`off_platform`**: paid directly to the driver (cash *or* UPI by QR). Uber cannot tell the difference. The user may set `cash` / `upi` by hand. |
| `payee_hint` | `driver_legal_name` (else `driver_first_name`). For off-platform UPI the bank narration shows the **driver**, not Uber; this is the future bank-matching key. |

## 3. Validate

| # | Check | On failure |
|---|---|---|
| V1 | Σ `fare_lines` == `total` | ⚠ needs review |
| V2 | Σ payment amounts == `total` | ⚠ needs review |
| V3 | `requested_at ≤ pickup_at ≤ dropoff_at ≤ paid_at` (allowing midnight rollover) | ⚠ needs review |
| V4 | DKIM (R2) passed | not recognised |

Evidence: V1 and V2 held exactly, to the paisa, for every trip collected.

## 4. Documents (reimbursement pack)

| Document | Role | In pack |
|---|---|---|
| Receipt email, as PDF | **Receipt**. Uber states: *"not a tax invoice but it can be used for official reimbursement purposes"* | Yes |
| Original email (`.eml`) | Source / provenance | Stored |

- The **"Download PDF" link is a click-tracked redirect** and may need a login. We don't follow it automatically.
- PDF rendering: on iPhone, native WebKit (`WKWebView.createPDF`); on the Mac test bench, export `.eml` + `.html` for now. The rendering is marked as *a rendering of the original email*.

## Identity and deduplication
- No trip ID in the visible text. Message key: Gmail message ID.
- Natural key (fallback): `(uber, requested_at, total_paise)`.

## Edge cases (not in v1)
- Payment by card or Uber's in-app UPI: payment label unknown; need a sample.
- Tip added later via "Rate or add extra": may send a new or updated receipt.
- Cancellation fee receipts; Uber One; Intercity / rentals.
- No Auto-ride sample yet. A printed Auto receipt showed no "Issued on behalf of" line; a `.eml` sample is needed.
