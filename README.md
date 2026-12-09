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

Proof that money left your account (a Google Pay or other UPI confirmation) is kept as a screenshot in your own Gmail, filed as a note to yourself. Tip lists the ones in the selected period in the **Payment screenshots** strip under the spending summary, and **Download all** gives you a ZIP for a claim.

- **On a computer:** **+ Add** and pick the images.
- **On iPhone, from Google Pay:** tap the share button on the payment screen, then **Tip**. Set this up once with a Shortcut:
  1. Open **Shortcuts** → **+** → name it **Tip**. In its settings (ⓘ), turn on **Show in Share Sheet** and set it to receive **Images** only.
  2. Add **Resize Image**, tap its **Image** and choose **Shortcut Input**, width **1080** (keeps the link small).
  3. Add **Convert Image** → **PNG**, **Preserve Metadata** off. (Not JPEG: JPEG turns transparent backgrounds black, and Google Pay's share image can come out all black.)
  4. Add **Base64 Encode** (Line Breaks: **None**), then **URL Encode**.
  5. Add **Text**: `https://sakshaymahna.github.io/tip/#shot=` followed by the **URL Encoded Text** variable.
  6. Add **Open URLs**.

  The share opens Tip in Safari with a preview. Tap **Save to Gmail** (the first time, approve the save permission). The image travels after the `#`, which browsers never send to a server, and Tip clears it from the address bar straight away.
- **Optional, any screen:** duplicate the Shortcut and add **Take Screenshot** at the start, then assign it to **Settings → Accessibility → Touch → Back Tap**.

Only screenshots Tip filed, or that you emailed yourself from your own account, are shown. A screenshot emailed to you by someone else never is. To remove one, tap its **×** (or **Clear all**): it moves to Gmail Trash, with **Undo**.

## Test

```
node test/run.mjs
```

Runs every template against its redacted samples and compares with `expected.json`. Samples are private (made from real emails), so they exist only on the maintainer's machine; elsewhere the tests report that no samples were found.

## Layout

```
index.html, style.css, app.js   the app
config.js                       your Google OAuth client ID
lib/                            email (MIME) parsing, ZIP writer, helpers
templates/                      one folder per template: spec and code (samples and expected outputs stay private)
test/run.mjs                    template tests
tools/redact.py                 strip personal data from .eml samples (Python: pip install -r tools/requirements.txt)
docs/                           decisions, research, archived drafts
```

## License

All rights reserved; see [LICENSE](LICENSE). The code is public to read and review, but it isn't open source: copying, modifying, redistributing or using it requires written permission.
