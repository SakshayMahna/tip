// Template swiggy.order v1 — see spec.md.
// v1 reads the email body and attachment names. Fields that need PDF text (invoice numbers, GST split)
// are not implemented yet.
import { htmlToLines } from '../../lib/mime.js';
import { paise, isMoney, istToIso, parseMonthDate, parseClock, toIso, senderAddress, dkimPass, isBulkMail } from '../../lib/util.js';

const SUBJECT = /^Your Swiggy order was (successfully delivered|delivered\b.*)$/;
const STAMP = /^([A-Za-z]{3}) (\d{1,2}), (\d{1,2}:\d{2}\s?[AP]M)$/; // "Mar 3, 7:41 PM" (IST, no year)
const INVOICE_PDF = /^\d+_merged\.pdf$/;
const IST = 330 * 60000;

// "₹12.99" -> 1299, "- ₹50" -> -5000, "FREE" -> 0, anything else -> null
const amount = s => s === 'FREE' ? 0 : /^-\s?₹/.test(s) ? -paise(s.replace(/^-\s?/, '')) : isMoney(s) ? paise(s) : null;

export default {
  id: 'swiggy.order',
  merchant: 'Swiggy',
  category: 'Food',
  gmailQuery: 'from:noreply@swiggy.in subject:"Your Swiggy order was"',
  // tile = logo badge (brand orange); chart colours validated against Zomato and Uber (light + dark)
  brand: { tile: '#FC8019', ink: '#FFFFFF', wordmark: 'swiggy', italic: false, chart: '#FC8019', chartDark: '#E07B1E' },

  match: email =>
    senderAddress(email.header('from')) === 'noreply@swiggy.in' &&
    dkimPass(email, 'swiggy.in') &&
    !isBulkMail(email) &&
    SUBJECT.test(email.header('subject')) &&
    /(^|\n)BILL DETAILS\n[\s\S]*\nPaid Via /.test(htmlToLines(email.html ?? '').join('\n')),

  extract(email) {
    const L = htmlToLines(email.html ?? '');
    const at = label => L.indexOf(label);
    const problems = [];
    const received = toIso(email.header('date'));

    // Order journey: restaurant(s), "placed" stamp, delivery name + address, "delivered" stamp.
    // Stamps carry no year: take it from the email date, stepping back a year across New Year.
    const ji = at('ORDER JOURNEY');
    const sent = new Date(Date.parse(received) + IST);
    const stampIso = s => {
      const m = s.match(STAMP), c = m && parseClock(m[3]);
      if (!c) return null;
      let day = parseMonthDate(`${m[1]} ${m[2]}, ${sent.getUTCFullYear()}`);
      if (day && day.m > sent.getUTCMonth()) day = { ...day, y: day.y - 1 };
      return day && istToIso(day.y, day.m, day.d, c.h, c.min);
    };
    const stamps = ji >= 0 ? L.slice(ji + 1).filter(l => STAMP.test(l)).slice(0, 2).map(stampIso) : [];
    const [placedAt = null, deliveredAt = null] = stamps;

    const oi = at('Order ID:');
    const orderId = oi >= 0 && /^\d{6,}$/.test(L[oi + 1]) ? L[oi + 1] : null;

    // Bill: "<item> xN" / amount, fee label / amount, add-on lines "With … (₹0)", and, in orders from
    // several restaurants, a restaurant-name header before its items. Ends at "Paid Via <method>".
    const bi = at('BILL DETAILS'), pi = L.findIndex(l => /^Paid Via /.test(l));
    const items = [], charges = [], headers = [];
    for (let i = bi + 1; bi >= 0 && i < pi; i++) {
      if (/\(₹[\d,.]+\)$/.test(L[i])) continue; // add-on choice, priced into the item
      const amt = i + 1 < pi ? amount(L[i + 1]) : null;
      if (amt == null) { headers.push(L[i]); continue; }
      const q = L[i].match(/^(.+) x(\d+)$/);
      if (q) items.push({ name: q[1], qty: +q[2], amount_paise: amt, restaurant: headers.at(-1) ?? null });
      else charges.push({ label: L[i], amount_paise: amt });
      i++;
    }
    const restaurants = headers.length ? headers : ji >= 0 ? [L[ji + 1]] : [];
    if (!headers.length) items.forEach(it => { it.restaurant = restaurants[0] ?? null; });
    const label = pi >= 0 ? L[pi].replace(/^Paid Via /, '') : null;
    const total = pi >= 0 ? amount(L[pi + 1] ?? '') : null;
    const saved = paise(L.map(l => l.match(/^(₹[\d,.]+) saved on this order$/)?.[1]).find(Boolean) ?? '');

    const documents = email.attachments.filter(a => INVOICE_PDF.test(a.filename)).map(a => ({ file: a.filename, role: 'tax_invoice' }));

    // Validation (spec V1–V3).
    const sum = [...items, ...charges].reduce((s, x) => s + x.amount_paise, 0);
    if (!orderId) problems.push('order id not found');
    if (total == null) problems.push('amount paid not found');
    else if (Math.abs(sum - total) >= 100) problems.push('bill lines do not add up to amount paid (V1)');
    if (!documents.length) problems.push('invoice PDF missing');
    else if (orderId && !documents.every(d => d.file.startsWith(orderId))) problems.push('order id differs in attachment name (V2)');
    if (!placedAt || !deliveredAt || deliveredAt < placedAt) problems.push('order times missing or out of order (V3)');

    const minutes = placedAt && deliveredAt ? Math.round((Date.parse(deliveredAt) - Date.parse(placedAt)) / 60000) : null;
    return {
      template: 'swiggy.order',
      status: problems.length ? 'needs_review' : 'validated',
      order_id: orderId,
      restaurants,
      placed_at: placedAt,
      delivered_at: deliveredAt,
      email_received_at: received,
      items,
      charges,
      total_paid_paise: total,
      savings_paise: saved,
      payment_label: label,
      payment_method: label?.toLowerCase() ?? null,
      documents,
      // common fields for the list view
      purchase_at: placedAt ?? received,
      amount_paise: total,
      title: restaurants.join(' + ') || 'Swiggy order',
      subtitle: [orderId && `Order #${orderId}`, items.length && `${items.length} item${items.length === 1 ? '' : 's'}`,
        minutes != null && `delivered in ${minutes} min`, label && `paid via ${label}`].filter(Boolean).join(' · '),
      problems,
    };
  },
};
