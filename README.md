<img src="assets/logo.svg" alt="" width="64">

# Tip: Transaction Intelligence Platform

A small browser app that finds receipts in your Gmail (Zomato and Swiggy orders, Uber trips, …) and lists them with their original invoices.

- **Private:** runs entirely in your browser. Tip reads Gmail; there is no server. The only mail it touches is payment screenshots: one you choose to save is inserted into your own mailbox as a note to yourself (`gmail.insert`: nothing is sent, and it skips the inbox), and one you delete in Tip is moved to Gmail Trash (`gmail.modify`, asked for only the first time you delete, and only ever used on Tip's own screenshot notes). The token (valid 1 hour) is kept in the tab's sessionStorage so a reload stays signed in; only the Gmail address is kept in localStorage for one-tap sign-in. Mail and receipts are never stored. Sign out clears both.
- **Templates:** each kind of receipt is one folder in [`templates/`](templates/). Adding a merchant = adding a folder.
- **Bulk download:** select receipts → one ZIP with the original invoices, the original emails and a `summary.csv`; or print all selected Uber receipts as one PDF.
- **Try it without Gmail:** "Try with sample receipts" loads the redacted samples, on a machine that has them. Samples are private and not in this repository, so the button is hidden elsewhere.

| Template | Extracts |
|---|---|
| [Zomato order](templates/zomato-order/spec.md) | order ID, restaurant, total; downloads the tax invoices |
| [Uber trip](templates/uber-trip/spec.md) | fare breakdown, payment, trip details; receipt printable to PDF |
| [Swiggy order](templates/swiggy-order/spec.md) | order ID, restaurant(s), items, bill lines, total, payment method; downloads the tax invoice PDF |

## Setup (once, ~10 min)

1. [Google Cloud console](https://console.cloud.google.com/) → create a project.
2. **APIs & Services → Library → Gmail API → Enable.**
3. **Google Auth Platform** (OAuth consent screen): User type *External*, app name *Tip*.
   - *Data access:* add scopes `https://www.googleapis.com/auth/gmail.readonly` , `https://www.googleapis.com/auth/gmail.insert` (to save payment screenshots) and `https://www.googleapis.com/auth/gmail.modify` (to move a deleted screenshot to Trash)
   - *Audience:* keep **Testing**, add your Gmail address as a test user.
4. **Clients → Create client → Web application.** Authorized JavaScript origins:
   - `http://localhost:8000` (local)
   - `https://<your-github-username>.github.io` (GitHub Pages)
5. Paste the client ID into [`config.js`](config.js).

Google will show an "unverified app" warning at sign-in; that's expected for a personal app in Testing mode. Sign-in lasts about an hour.

## Run

```
python3 -m http.server 8000      # then open http://localhost:8000
```

**GitHub Pages:** push to a public repo → *Settings → Pages → Deploy from branch* (`main`, `/ root`).

## Payment screenshots

Proof that money left your account (a Google Pay or other UPI confirmation) is kept as a screenshot in your own Gmail, filed as a note to yourself. Tip links each one to the receipt it paid for, so there is no separate list: a linked screenshot shows as 📎 on its receipt and goes into that receipt's folder in the ZIP. Add one from the share sheet (below) or with **+ Screenshot** next to Refresh; **📎 N** next to it lists every screenshot in the period: not linked, linked, no receipt, and duplicates (the same payment saved twice, recognised by its transaction ID).

- **On a computer:** **+ Add** and pick the images, or copy an image and press ⌘V / Ctrl+V in Tip.
- **On iPhone, from Google Pay:** tap the share button on the payment screen, then **Tip**. Set this up once with a Shortcut:
  1. Open **Shortcuts** → **+** → name it **Tip**. In its settings (ⓘ), turn on **Show in Share Sheet** and set it to receive **Images** only.
  2. Add **Copy to Clipboard**. Its input should read **Shortcut Input** (tap it to choose that if not). Tap **›** and turn on **Local Only**, so the image doesn't sync to your other devices.
  3. Add **Open URLs** with `https://sakshaymahna.github.io/tip/#paste`.

  The share opens Tip in Safari. Tap **Paste & save**, then iPhone's **Paste** bubble: it's saved. If Tip isn't signed in in that tab, the button reads **Paste** and you tap **Save to Gmail** on the preview to sign in (the first time, approve the save permission). Tip can't read your clipboard on its own: only when you tap Paste. If pasting doesn't work, **Choose image** picks it from Photos instead.
- **Optional, any screen:** duplicate the Shortcut and add **Take Screenshot** at the start, then assign it to **Settings → Accessibility → Touch → Back Tap**.

Saving is instant. The next time you open Tip it reads the screenshot's details in your browser (amount, payee, time, status, UPI reference; Google Pay screens for now), links it to its receipt, and re-files the note once with both, so each screenshot is read and linked only once (when Tip's parser improves, it re-parses the stored text on load, without reading the image again) (re-filing uses the delete permission; without it, screenshots are read again on each visit). The link is also written in the note's text, so you can find it in Gmail. The reader is [Tesseract.js](vendor/tesseract/README.md), served by Tip itself: about 7 MB, downloaded the first time a screenshot is read.

**Matching.** Tip pairs each screenshot with the receipt it paid for, using a score that combines time (the main signal: when you paid vs when the order was placed or the Uber trip ended), amount (exact for Zomato and Swiggy; for Uber trips paid to the driver, paying more than the fare counts as a tip) and payee (weak for Uber, where you pay the driver). A confident match is linked and saved. When a screenshot can't be linked, one line appears above the receipts ("1 payment screenshot not linked to a receipt · **Review**"): there you can accept Tip's best guess (**✓ Yes**), reject it (**✗ Not this**), pick the receipt yourself (**Link to…**), or mark it **No receipt** (a shop or a person, say). A payment with no receipt within 3 days is marked No receipt by itself. Open a receipt or a screenshot to see why it matched, or to unlink it. Your choices are saved with the screenshot in Gmail, always override the model, and can be undone.

**Delete Tip data** (next to Sign out) moves everything Tip saved in your Gmail to Trash: every screenshot note it filed (any date), with what it read and your choices, and the learned matching model. Screenshots you emailed yourself and your receipts are not touched. It's Trash rather than permanent deletion because permanent deletion needs full Gmail access; Gmail empties Trash after 30 days, or empty it yourself.

Only screenshots Tip filed, or that you emailed yourself from your own account, are shown. A screenshot emailed to you by someone else never is. To remove one, open it and tap **Delete** (also in Review): it moves to Gmail Trash, with **Undo**.

## Test

```
node test/run.mjs
```

Runs every template against its redacted samples and compares with `expected.json`. Samples are private (made from real emails), so they exist only on the maintainer's machine; elsewhere the tests report that no samples were found.

## Layout

```
index.html, style.css, app.js   the app
config.js                       your Google OAuth client ID
lib/                            email (MIME) parsing, ZIP writer, payment screenshots (shots.js),
                                screenshot reading (ocr.js) and parsing (screens.js),
                                screenshot ↔ receipt matching (match.js), helpers
vendor/tesseract/               Tesseract.js text recognition, self-hosted (Apache-2.0; see its README)
templates/                      one folder per template: spec and code (samples and expected outputs stay private)
test/run.mjs                    template tests, plus screenshot parser and matching tests
tools/ocr-test.html             run the screenshot reader on local images (dev)
tools/redact.py                 strip personal data from .eml samples (Python: pip install -r tools/requirements.txt)
docs/                           decisions, research, archived drafts
```

## License

All rights reserved; see [LICENSE](LICENSE). The code is public to read and review, but it isn't open source: copying, modifying, redistributing or using it requires written permission. Third-party code in `vendor/` keeps its own licence (Tesseract.js: Apache-2.0).
