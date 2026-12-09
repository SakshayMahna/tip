<img src="assets/logo.svg" alt="" width="64">

# Tip: Transaction Intelligence Platform

A small browser app that finds receipts in your Gmail (Zomato and Swiggy orders, Uber trips, …) and lists them with their original invoices.

- **Private:** runs entirely in your browser. Tip reads Gmail and never sends, deletes or edits mail; there is no server. The only thing it writes is a payment screenshot you choose to save, inserted into your own mailbox as a note to yourself (`gmail.insert`: nothing is sent, and it skips the inbox). The token (valid 1 hour) is kept in the tab's sessionStorage so a reload stays signed in; only the Gmail address is kept in localStorage for one-tap sign-in. Mail and receipts are never stored. Sign out clears both.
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
   - *Data access:* add scopes `https://www.googleapis.com/auth/gmail.readonly` and `https://www.googleapis.com/auth/gmail.insert` (the second is only used to save payment screenshots)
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
