// Template zomato.order v1 — see spec.md.
// v1 reads the email body and attachment names. Fields that need PDF text (ordered_at, items, invoice
// numbers/totals) and check V1 (invoices sum to total) are not implemented yet.
import { htmlToLines } from '../../lib/mime.js';
import { paise, toIso, senderAddress, dkimPass, isBulkMail } from '../../lib/util.js';

const SUBJECT = /^Your Zomato order from (.+)$/;
const ROLES = [
  [/^Order_Invoice\d+\.pdf$/, 'tax_invoice'],
  [/^User_Charge_Invoice\d+\.pdf$/, 'tax_invoice'],
  [/^Order_ID_\d+\.pdf$/, 'supporting'],
];

export default {
  id: 'zomato.order',
  merchant: 'Zomato',
  category: 'Food',
  gmailQuery: 'from:noreply@zomato.com subject:"Your Zomato order from"',
  // tile = logo badge (brand colours); chart = series colour, validated for colour-blind separation
  brand: { tile: '#E23744', ink: '#FFFFFF', wordmark: 'zomato', italic: true, chart: '#E23744', chartDark: '#EE4F7C' },

  match: email =>
    senderAddress(email.header('from')) === 'noreply@zomato.com' &&
    dkimPass(email, 'zomato.com') &&
    !isBulkMail(email) &&
    SUBJECT.test(email.header('subject')) &&
    email.attachments.some(a => /^Order_Invoice\d+\.pdf$/.test(a.filename)),

  extract(email) {
    const lines = htmlToLines(email.html ?? '');
    const text = lines.join('\n');
    const orderId = text.match(/ORDER ID:\s*(\d{6,})/)?.[1] ?? null;
    const total = paise(text.match(/Total paid\s*-\s*(₹[\d,.]+)/)?.[1] ?? '');
    const minutes = +(text.match(/delivered in just\s*(\d+)\s*minutes/)?.[1] ?? NaN);
    const received = toIso(email.header('date'));

    const documents = ROLES.flatMap(([re, role]) =>
      email.attachments.filter(a => re.test(a.filename)).map(a => ({ file: a.filename, role })));

    const problems = [];
    if (!orderId) problems.push('order id not found');
    if (total == null) problems.push('total not found');
    if (orderId && !email.attachments.every(a => a.filename.includes(orderId))) problems.push('order id differs in attachment names (V2)');
    if (documents.length < 2) problems.push('expected tax invoice attachments missing');

    const restaurant = email.header('subject').match(SUBJECT)[1];
    return {
      template: 'zomato.order',
      status: problems.length ? 'needs_review' : 'validated',
      order_id: orderId,
      restaurant_name: restaurant,
      total_paid_paise: total,
      delivery_minutes: Number.isFinite(minutes) ? minutes : null,
      email_received_at: received,
      payment_method: 'digital_unknown',
      documents,
      // common fields for the list view
      purchase_at: Number.isFinite(minutes) ? toIso(Date.parse(received) - minutes * 60000) : received,
      amount_paise: total,
      title: restaurant,
      subtitle: [orderId && `Order #${orderId}`, Number.isFinite(minutes) && `delivered in ${minutes} min`].filter(Boolean).join(' · '),
      problems,
    };
  },
};
