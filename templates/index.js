// Template registry. To add a template: create templates/<name>/template.js and list it here.
// Order matters: it is the colour order of merchants in charts and legends.
import zomatoOrder from './zomato-order/template.js';
import uberTrip from './uber-trip/template.js';
import swiggyOrder from './swiggy-order/template.js';

export const TEMPLATES = [zomatoOrder, uberTrip, swiggyOrder];

// Returns { template, record } for the first template that recognises the email, or null.
export function recognise(email) {
  for (const t of TEMPLATES) {
    if (t.match(email)) return { template: t, record: t.extract(email) };
  }
  return null;
}
