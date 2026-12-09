"""Redact personal data from a Gmail .eml sample so it can be committed as a template sample.

Usage:
    python tools/redact.py IN.eml OUT.eml [--map tools/redact.local.json]

The map file (gitignored) has:
    "replace":    {"real value": "fake value", ...}  case-insensitive, longest first; applied to
                  headers, HTML/text bodies, attachment filenames and PDF attachment text
    "leak_check": ["term", ...]  output is refused if any term survives (case-insensitive)

What the tool does:
    - keeps only the headers templates use: From, To, Subject, Date,
      Authentication-Results (dkim verdicts only), List-Unsubscribe (placeholder URL)
    - rewrites every URL in the HTML/text body to https://redacted.invalid/ (tracking links,
      unsubscribe tokens and map images can identify you)
    - replaces UUIDs with a fixed placeholder
    - rebuilds PDF attachments as plain-text PDFs carrying the redacted text, line by line
      (layout is not preserved, text order is)
    - drops non-PDF attachments
"""
from __future__ import annotations

import argparse
import io
import json
import re
import sys
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from pathlib import Path

from pypdf import PdfReader
from reportlab.lib.pagesizes import A4, landscape
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

PLACEHOLDER_URL = "https://redacted.invalid/"
UUID_RE = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
URL_RE = re.compile(r"""https?://[^\s"'<>)]+""")
ATTR_URL_RE = re.compile(r"""(\b(?:href|src|background)\s*=\s*)(["'])(?!cid:)[^"']*\2""", re.I)
CSS_URL_RE = re.compile(r"""url\(\s*['"]?(?!cid:)[^)'"]+['"]?\s*\)""", re.I)
DKIM_RE = re.compile(r"dkim=(\w+)\s+header\.i=(@[\w.-]+)", re.I)
FONT_CANDIDATES = [  # must contain the ₹ glyph
    "/System/Library/Fonts/Geneva.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]


class Redactor:
    def __init__(self, mapping: dict[str, str], leak_terms: list[str]):
        pairs = sorted(mapping.items(), key=lambda kv: len(kv[0]), reverse=True)
        self._rules = [(re.compile(re.escape(k), re.I), v) for k, v in pairs]
        self.leak_terms = [t.lower() for t in leak_terms]

    def text(self, s: str) -> str:
        for pattern, repl in self._rules:
            s = pattern.sub(repl, s)
        return UUID_RE.sub("00000000-0000-0000-0000-000000000000", s)

    def body(self, s: str, is_html: bool) -> str:
        s = self.text(s)
        if is_html:
            s = ATTR_URL_RE.sub(lambda m: f"{m.group(1)}{m.group(2)}{PLACEHOLDER_URL}{m.group(2)}", s)
            s = CSS_URL_RE.sub(f"url({PLACEHOLDER_URL})", s)
        return URL_RE.sub(PLACEHOLDER_URL, s)

    def leaks(self, s: str) -> list[str]:
        low = s.lower()
        return [t for t in self.leak_terms if t in low]


def _font() -> str:
    for path in FONT_CANDIDATES:
        if Path(path).exists():
            pdfmetrics.registerFont(TTFont("RedactFont", path))
            return "RedactFont"
    print("warning: no font with ₹ found; ₹ will not render in rebuilt PDFs", file=sys.stderr)
    return "Helvetica"


def rebuild_pdf(data: bytes, r: Redactor, font: str) -> tuple[bytes, str]:
    pages = [r.text(p.extract_text() or "") for p in PdfReader(io.BytesIO(data)).pages]
    buf = io.BytesIO()
    size = landscape(A4)
    c = canvas.Canvas(buf, pagesize=size)
    c.setTitle("Redacted sample")
    for text in pages:
        y = size[1] - 30
        for line in text.splitlines():
            c.setFont(font, 7)
            c.drawString(24, y, line)
            y -= 10
        c.showPage()
    c.save()
    return buf.getvalue(), "\n".join(pages)


def redact(raw: bytes, r: Redactor) -> tuple[bytes, list[str]]:
    msg = BytesParser(policy=policy.default).parsebytes(raw)
    out = EmailMessage()
    for h in ("From", "To", "Subject", "Date"):
        if msg[h]:
            out[h] = r.text(str(msg[h]))
    for ar in msg.get_all("Authentication-Results", []) or []:
        verdicts = DKIM_RE.findall(str(ar))
        if verdicts:
            out["Authentication-Results"] = "mx.google.com; " + "; ".join(
                f"dkim={v} header.i={d}" for v, d in verdicts)
    if msg["List-Unsubscribe"]:
        out["List-Unsubscribe"] = f"<{PLACEHOLDER_URL}unsubscribe>"

    checked: list[str] = [str(v) for _, v in out.items()]
    html = msg.get_body(preferencelist=("html",))
    plain = msg.get_body(preferencelist=("plain",))
    if plain is not None:
        out.set_content(r.body(plain.get_content(), is_html=False))
        checked.append(out.get_content())
    if html is not None:
        h = r.body(html.get_content(), is_html=True)
        checked.append(h)
        if plain is not None:
            out.add_alternative(h, subtype="html")
        else:
            out.set_content(h, subtype="html")

    font = None
    for part in msg.iter_attachments():
        if part.get_content_type() != "application/pdf":
            print(f"dropping non-PDF attachment: {part.get_filename()}", file=sys.stderr)
            continue
        font = font or _font()
        pdf, text = rebuild_pdf(part.get_payload(decode=True), r, font)
        name = r.text(part.get_filename() or "attachment.pdf")
        out.add_attachment(pdf, maintype="application", subtype="pdf", filename=name)
        checked += [name, text]

    return out.as_bytes(), sorted({t for s in checked for t in r.leaks(s)})


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("src", type=Path)
    ap.add_argument("dst", type=Path)
    ap.add_argument("--map", type=Path, default=Path(__file__).with_name("redact.local.json"))
    a = ap.parse_args()
    cfg = json.loads(a.map.read_text())
    r = Redactor(cfg.get("replace", {}), cfg.get("leak_check", []))
    data, leaks = redact(a.src.read_bytes(), r)
    if leaks:
        print(f"REFUSED {a.src.name}: personal terms survived: {leaks}", file=sys.stderr)
        return 1
    a.dst.parent.mkdir(parents=True, exist_ok=True)
    a.dst.write_bytes(data)
    print(f"ok  {a.src.name} -> {a.dst}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
