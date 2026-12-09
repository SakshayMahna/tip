// Template uber.trip v1 — see spec.md.
import { htmlToLines } from '../../lib/mime.js';
import { paise, isMoney, istToIso, parseMonthDate, parseClock, senderAddress, dkimPass, isBulkMail } from '../../lib/util.js';

const SUBJECT = /^Your \w+ (morning|afternoon|evening|night) trip with Uber$/;
const isClock = s => parseClock(s) != null;

export default {
  id: 'uber.trip',
  merchant: 'Uber',
  category: 'Transport',
  gmailQuery: 'from:noreply@uber.com subject:"trip with Uber"',
  // tile = logo badge (brand colours); chart = Uber accent blue (brand black reads as gray in charts)
  brand: { tile: '#000000', ink: '#FFFFFF', wordmark: 'Uber', italic: false, chart: '#276EF1', chartDark: '#5B91F5' },

  match: email =>
    senderAddress(email.header('from')) === 'noreply@uber.com' &&
    dkimPass(email, 'uber.com') &&
    !isBulkMail(email) &&
    SUBJECT.test(email.header('subject')) &&
    /(^|\n)Total\n₹/.test(htmlToLines(email.html ?? '').join('\n')),

  extract(email) {
    const L = htmlToLines(email.html ?? '');
    const at = label => L.indexOf(label);
    const problems = [];

    // Trip date + request time: first "Mon D, YYYY" line followed by a clock line.
    const di = L.findIndex((l, i) => parseMonthDate(l) && isClock(L[i + 1] ?? ''));
    const day = di >= 0 ? parseMonthDate(L[di]) : null;
    const istIso = (clock, addDays = 0) => {
      const c = parseClock(clock);
      return day && c ? istToIso(day.y, day.m, day.d + addDays, c.h, c.min) : null;
    };
    const requestedAt = di >= 0 ? istIso(L[di + 1]) : null;

    // Total, then label/amount fare lines until "Payments".
    const ti = at('Total'), pi = at('Payments');
    const total = ti >= 0 ? paise(L[ti + 1]) : null;
    const fareLines = [];
    for (let i = ti + 2; ti >= 0 && i + 1 < pi; i += 2) {
      if (!isMoney(L[i + 1])) { problems.push(`unexpected fare line "${L[i]}"`); break; }
      fareLines.push({ label: L[i], amount_paise: paise(L[i + 1]) });
    }

    // Payments: label, amount, "M/D/YY h:mm AM" (possibly several).
    const payments = [];
    for (let i = pi + 1; pi >= 0 && isMoney(L[i + 1] ?? ''); i += 3) {
      const m = (L[i + 2] ?? '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}) (\d{1,2}:\d{2} [AP]M)$/i);
      const c = m && parseClock(m[4]);
      payments.push({ label: L[i], amount_paise: paise(L[i + 1]), paid_at: c ? istToIso(2000 + +m[3], +m[1] - 1, +m[2], c.h, c.min) : null });
    }

    // Trip details.
    const tdi = at('Trip details');
    const product = tdi >= 0 ? L[tdi + 1] : null;
    const dist = (tdi >= 0 ? L[tdi + 2] : '').match(/([\d.]+) kilometres, (?:(\d+) hours? )?(\d+) minutes?/);
    const plateI = at('License Plate:');
    const clocks = plateI >= 0 ? L.slice(plateI + 2).filter(isClock).slice(0, 2) : [];
    const pickupAt = clocks[0] ? istIso(clocks[0]) : null;
    let dropoffAt = clocks[1] ? istIso(clocks[1]) : null;
    if (pickupAt && dropoffAt && dropoffAt < pickupAt) dropoffAt = istIso(clocks[1], 1); // past midnight

    const driverFirst = L.map(l => l.match(/^You rode with (.+)$/)?.[1]).find(Boolean) ?? null;
    const driverLegal = L.map(l => l.match(/Issued on behalf of (.+?)\s*$/)?.[1]).find(Boolean) ?? null;
    const label = payments[0]?.label ?? null;

    // Validation (spec V1–V3).
    const sum = a => a.reduce((s, x) => s + x.amount_paise, 0);
    if (total == null) problems.push('total not found');
    if (sum(fareLines) !== total) problems.push('fare lines do not add up to total (V1)');
    if (sum(payments) !== total) problems.push('payments do not add up to total (V2)');
    const times = [requestedAt, pickupAt, dropoffAt, payments[0]?.paid_at];
    if (times.some(t => !t) || times.some((t, i) => i && t < times[i - 1])) problems.push('trip times out of order (V3)');

    return {
      template: 'uber.trip',
      status: problems.length ? 'needs_review' : 'validated',
      requested_at: requestedAt,
      total_paise: total,
      fare_lines: fareLines,
      payment_label: label,
      payment_amount_paise: payments[0]?.amount_paise ?? null,
      paid_at: payments[0]?.paid_at ?? null,
      payment_method: label === 'Cash' ? 'off_platform' : label?.toLowerCase() ?? null,
      product,
      distance_km: dist ? +dist[1] : null,
      duration_min: dist ? (+dist[2] || 0) * 60 + +dist[3] : null,
      pickup_at: pickupAt,
      dropoff_at: dropoffAt,
      driver_first_name: driverFirst,
      driver_legal_name: driverLegal,
      license_plate: plateI >= 0 ? L[plateI + 1] : null,
      documents: [{ file: 'receipt (rendered email)', role: 'receipt' }],
      // common fields for the list view
      purchase_at: requestedAt,
      amount_paise: total,
      title: product ? `${product} trip` : 'Trip',
      subtitle: [dist && `${dist[1]} km`, dist && `${(+dist[2] || 0) * 60 + +dist[3]} min`, label === 'Cash' ? 'paid to driver' : label].filter(Boolean).join(' · '),
      problems,
    };
  },
};
