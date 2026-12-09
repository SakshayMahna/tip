# Template `swiggy.order` v1: Swiggy delivered food order

- Status: **v1 implemented** for the email body and attachment names (happy path). Fields from the invoice PDF (invoice numbers, GST split, restaurant GSTIN) are pending: they need pdf.js.
- Samples: `samples/` (**private**: made from real emails, kept on the maintainer's machine and never published): `receipt-*.eml` must match, `not-receipt-*.eml` must not
- Expected outputs: `expected.json` (private, next to the samples)
- Category: **Food**

## 1. Recognise

All of these must hold:

| # | Rule | Sample value |
|---|---|---|
| R1 | From address is exactly `noreply@swiggy.in` | `Swiggy <noreply@swiggy.in>` |
| R2 | `Authentication-Results` contains `dkim=pass` for `swiggy.in` or a subdomain | `dkim=pass header.i=@swiggy.in` |
| R3 | No `List-Unsubscribe` header | absent |
| R4 | Subject matches `^Your Swiggy order was (successfully delivered\|delivered…)$` | `Your Swiggy order was delivered on time` |
| R5 | Body has a `BILL DETAILS` section ending in `Paid Via <method>` | present |

Subjects seen in 6 months of real mail: *successfully delivered*, *delivered on time*, *delivered superfast*, *delivered before time*. Not matched (by design): `Alert : Payment Failed for your Order …`.

Negative samples: marketing mail from the **same** address `noreply@swiggy.in`, DKIM-signed by swiggy.in. Only R3 (List-Unsubscribe) and R4 separate them, so both are required: `not-receipt-promo-*.eml`.

## 2. Extract (email body: HTML → text lines)

```
₹95 saved on this order                               (all values here are made up)
ORDER JOURNEY
Sample Cafe, Sample Bakery                            ← restaurant(s); single-restaurant orders may add an address line
Mar 3, 7:41 PM                                        ← placed (IST, no year)
<name> / <delivery address>
Mar 3, 8:19 PM                                        ← delivered
Order ID: / 900000000000001
BILL DETAILS
Sample Cafe                                           ← restaurant header (only in multi-restaurant orders)
Veg Sandwich x1 / ₹180                                ← item
Sample Bakery
Masala Chai x1 / ₹90
With No Sugar (₹0)                                    ← add-on choice (skipped)
Restaurant Packaging / ₹20                            ← charge
Platform fee with GST / ₹12.99
Discount Applied (SAVE50) / - ₹50                     ← negative charge
Delivery Fee (FREE with Swiggy One) / FREE            ← zero charge
Taxes / ₹12.40
Paid Via Bank / ₹265                                  ← total paid and method
```

| Field | Rule |
|---|---|
| `order_id` | line after `Order ID:` |
| `restaurants[]` | restaurant headers in the bill; else the line after `ORDER JOURNEY` |
| `placed_at`, `delivered_at` | 1st and 2nd `Mon D, h:mm AM` stamps after `ORDER JOURNEY`, IST. Year from the email `Date` (IST), minus one if the stamp's month is later than the email's (New Year) |
| `items[]` | `<name> xN` + amount → `{name, qty, amount_paise, restaurant}` |
| `charges[]` | other label + amount pairs → `{label, amount_paise}`; `- ₹x` is negative, `FREE` is 0 |
| `total_paid_paise`, `payment_label` | `Paid Via <label>` + amount |
| `savings_paise` | `₹N saved on this order` (informational) |
| `payment_method` | `payment_label` lower-cased (`bank`, `upi`, …) |
| `documents[]` | attachment `<order_id>_merged.pdf` → `tax_invoice` |
| `purchase_at` | `placed_at` |

## 3. Validate

| # | Check | On failure |
|---|---|---|
| V1 | `sum(items) + sum(charges)` within ₹1 of `total_paid`: Swiggy rounds the payable amount to the rupee (e.g. 265.39 → 265) | ⚠ needs review |
| V2 | The invoice PDF name starts with `order_id` | ⚠ needs review |
| V3 | `placed_at` ≤ `delivered_at` | ⚠ needs review |

## 4. Documents (reimbursement pack)

| File | Role | Contents |
|---|---|---|
| `<order_id>_merged.pdf` | tax_invoice | One PDF holding, per restaurant: the restaurant's tax invoice (issued by Swiggy Limited on its behalf; food + packaging + GST) and Swiggy's platform-fee invoice. Sub-orders in a multi-restaurant order have their own order IDs inside the PDF. |
| original email (`.eml`) | supporting | the bill breakdown above |

## 5. Known gaps

- Instamart / Genie / Dineout emails: not seen in samples; not matched.
- Cancelled or refunded orders and `Payment Failed` alerts: not handled.
- Invoice totals don't add up to the email total on their own (the platform fee is invoiced separately, and discounts are split). A V4 against the PDF needs pdf.js.
