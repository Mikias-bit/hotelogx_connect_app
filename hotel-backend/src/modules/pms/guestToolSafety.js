const argumentsByTool = {
  get_my_reservation: [], search_upsell_products: ['query'], quote_upsell: ['product_id', 'quantity', 'consumption_utc'], post_accepted_upsell: ['offer_id'],
  search_booking_availability: ['check_in', 'check_out', 'adults', 'children_ages'],
  quote_booking: ['check_in', 'check_out', 'adults', 'children_ages', 'category_id', 'rate_id', 'first_name', 'last_name', 'email', 'phone'],
  create_accepted_booking: ['offer_id'],
};
export function validateGuestToolArguments(name, args) {
  const fields = argumentsByTool[name];
  if (!fields || !args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).sort().join() !== [...fields].sort().join()) throw new Error('Invalid guest tool arguments');
  for (const [key, value] of Object.entries(args)) {
    if (key === 'children_ages') { if (!Array.isArray(value) || value.length > 10 || value.some(v => !Number.isInteger(v) || v < 0 || v > 17)) throw new Error('Invalid guest tool arguments'); }
    else if (['quantity', 'adults'].includes(key)) { if (!Number.isInteger(value) || value < 1 || value > 20) throw new Error('Invalid guest tool arguments'); }
    else if (typeof value !== 'string' || !value.trim() || value.length > 500) throw new Error('Invalid guest tool arguments');
  }
  if (['post_accepted_upsell', 'create_accepted_booking'].includes(name) && !/^[a-f0-9]{12}$/i.test(args.offer_id)) throw new Error('Invalid offer reference');
}
function cardNumber(value) {
  const digits = value.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19 || /^(\d)\1+$/.test(digits)) return false;
  let sum = 0, twice = false;
  for (let i = digits.length - 1; i >= 0; i--) { let digit = +digits[i]; if (twice && (digit *= 2) > 9) digit -= 9; sum += digit; twice = !twice; }
  return sum % 10 === 0;
}
export function redactSensitiveText(value) {
  return String(value || '').replace(/\b(?:\d[ -]?){12,18}\d\b/g, match => cardNumber(match) ? '[payment number removed]' : match)
    .replace(/\b(cvv|cvc|pin|password|api[_ -]?key|access[_ -]?token)\s*[:=]\s*[^\s,;]+/gi, '$1: [removed]');
}
export function sanitizeGuestData(value) {
  if (typeof value === 'string') return redactSensitiveText(value);
  if (Array.isArray(value)) return value.map(sanitizeGuestData);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !/card|cvv|cvc|passport|identitydocument|internal.?notes?|staff.?notes?|password|secret|token|payment.?instrument|^(?:customers?|guests?|profiles?|emails?|phones?|addresses|dateofbirth|birthdate)$/i.test(key)).map(([key, item]) => [key, sanitizeGuestData(item)]));
}
export function guestToolResult(name, result) {
  if (result.isError) return { isError: true, content: [{ type: 'text', text: 'Hotel system request failed.' }] };
  let data = result.structuredContent;
  if (!data) { try { data = JSON.parse(result.content?.find(c => c.type === 'text')?.text || '{}'); } catch { throw new Error('Invalid guest tool response'); } }
  if (name === 'get_my_reservation') {
    // Exclude guest profiles, other stays, free-text notes and payment records.
    const allowed = ['Number', 'State', 'ScheduledStartUtc', 'ScheduledEndUtc', 'RoomNumber', 'room_number', 'mealPlan', 'meal_plan', 'breakfast_included', 'status'];
    const unavailable = data.reply_text || data.replyText || data.status === 'staff_check';
    data = Object.fromEntries(Object.entries(data).filter(([key]) => allowed.includes(key)));
    if (unavailable) data.reply_text = 'Front Office needs to check this reservation request. I cannot provide unverified reservation details.';
  } else if (name === 'search_upsell_products') {
    const fields = ['product_id', 'name', 'unit_amount', 'currency', 'source'];
    data = { products: (Array.isArray(data.products) ? data.products : []).map(product => Object.fromEntries(Object.entries(product).filter(([key]) => fields.includes(key)))) };
  }
  const safe = sanitizeGuestData(data);
  return { structuredContent: safe, content: [{ type: 'text', text: JSON.stringify(safe) }] };
}
