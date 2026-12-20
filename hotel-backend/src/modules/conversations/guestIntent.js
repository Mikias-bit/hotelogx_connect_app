import { readFileSync } from 'node:fs';

export const guestIntentRegistry = JSON.parse(readFileSync(new URL('./guestIntentRegistry.json', import.meta.url), 'utf8'));
const parents = new Map(guestIntentRegistry.parents.map(row => [row.code, row]));
export const normalizeGuestText = text => String(text || '').normalize('NFKC').replace(/[’‘]/g, "'").toLowerCase()
  .replace(/\b(duve|duvett|duvetts|duvets)\b/g, 'duvet').replace(/\b(pillo|pilow|pilows)\b/g, 'pillow').replace(/\b(towl|towls|towles)\b/g, 'towel');

// Item identity, requested action and modifiers are separate. "Extra" is never a sales signal.
export const supplyItems = [
  ['blanket', 'extra_blanket', /\bblankets?\b/i, 'Extra blanket'],
  ['duvet', 'extra_duvet', /\bduvets?\b/i, 'Extra duvet'],
  ['pillow', 'extra_pillow', /\bpillows?\b/i, 'Extra pillows'],
  ['towel', 'extra_towels', /\btowels?\b/i, 'Fresh towels'],
  ['bedding', 'extra_bedding', /\b(bed\s?sheets?|sheets?|bedding|linen)\b/i, 'Fresh bedding'],
  ['toilet paper', 'toilet_paper', /\b(toilet (?:paper|rolls?))\b/i, 'Toilet paper'],
  ['tissue', 'tissues', /\b(tissues?|napkins?)\b/i, 'Tissues'],
  ['toiletries', 'extra_toiletries', /\b(toiletries|shampoo|conditioner|soap|body wash|shower gel|toothbrush|toothpaste|dental kit|shaving kit|razor)\b/i, 'Toiletries replenishment'],
  ['water', 'water', /\b(?:bottles? of water|water bottles?|drinking water|water)\b/i, 'Drinking water'],
  ['tea or coffee', 'tea_coffee', /\b(coffee (?:capsules?|pods?)|tea bags?|coffee|tea)\b/i, 'Tea / coffee supplies'],
  ['iron', 'iron_board', /\b(ironing board|iron|steamer)\b/i, 'Iron & ironing board'],
  ['laundry bag', 'laundry_bag', /\blaundry bags?\b/i, 'Laundry bag'],
  ['bathrobe', 'extra_toiletries', /\b(bathrobes?|robes?|slippers?)\b/i, 'Bathrobes & slippers'],
  ['heater', 'heater_availability', /\b(?:portable )?heaters?\b/i, 'Portable heater availability check'],
];
const requestWords = /\b(want|need|would like|request|bring|send|deliver|provide|give|please|extra|another|more|could|can|may|borrow|replace|change|refill|replenish|fresh|ran out|out of|used up)\b|\bdo you have\b|\b(?:is|are)\b.{0,30}\bavailable\b/i;
const priceWords = /\b(price|cost|charge|buy|purchase|how much|pay for)\b/i;
const negated = /\b(don't|do not|no longer|not need|no need|don't need|do not need)\b/i;
const fault = /\b(broken|not working|doesn't work|isn't working|won't|will not|does not work|is not working|leaks?|leaking|clogged|blocked|damaged|repair|fix|sparking|flickering|noisy|too loud|stuck|not cooling|not close|can't connect|cannot connect|can't open|cannot open|dead|flat|no (?:hot water|heating|power|electricity))\b/i;
const problems = [
  ['no_hot_water', /\bno hot water\b/i, 'No hot water'],
  ['ac_not_working', /\b(ac|air condition(?:ing|er)?|hvac|thermostat)\b/i, 'AC / climate control issue'],
  ['room_too_cold', /\b(heating|heater|cold|freezing)\b/i, 'Heating / room temperature'],
  ['room_too_hot', /\bhot\b/i, 'Room temperature'],
  ['remote_battery', /\b(remote|batter(?:y|ies))\b/i, 'Remote / batteries'],
  ['tv_problem', /\b(tv|television|channels)\b/i, 'TV issue'],
  ['wifi_problem', /\b(wi-?fi|internet|connection)\b/i, 'Wi-Fi issue'],
  ['power_outage', /\b(electricity|power outage|no power)\b/i, 'Power outage'],
  ['socket_problem', /\b(socket|outlet|wiring|plug)\b/i, 'Electrical socket issue'],
  ['light_problem', /\b(light|bulb|lamp)\b/i, 'Lighting issue'],
  ['water_leak', /\b(leak|leaking)\b/i, 'Water leak'],
  ['toilet_blocked', /\btoilet\b/i, 'Toilet issue'],
  ['sink_blocked', /\b(sink|drain|clogged)\b/i, 'Sink / drain issue'],
  ['shower_problem', /\b(shower|tap|faucet|plumbing)\b/i, 'Shower / plumbing issue'],
  ['keycard_problem', /\b(key ?card|key)\b/i, 'Keycard issue'],
  ['door_lock', /\b(door|lock)\b/i, 'Door / lock issue'],
  ['safe_problem', /\bsafe\b/i, 'In-room safe issue'],
  ['window_problem', /\bwindow\b/i, 'Window issue'],
  ['fridge_problem', /\b(fridge|refrigerator|minibar)\b/i, 'Fridge issue'],
  ['elevator_problem', /\b(elevator|lift)\b/i, 'Elevator issue'],
];
const numbers = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
export function extractRequestEntities(text, item) {
  const normalized = normalizeGuestText(text);
  const quantityMatch = /\b(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:(?:more|extra|fresh|clean)\s+)?(?:blankets?|duvets?|pillows?|towels?|sheets?|bottles?|capsules?|pods?|bags?|rolls?|heaters?|irons?|robes?|slippers?|shampoos?|soaps?|tissues?|toothbrush(?:es)?|shower gels?|laundry bags?)\b/i.exec(normalized)
    || /\b(?:make (?:it|that)|change (?:it|that) to|instead (?:of \w+ )?(?:make it )?)\s*(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten)\b/i.exec(normalized);
  const time = /\b(?:at|by|after|around|for)\s+(\d{1,2})(?::([0-5]\d))?\s*(am|pm)?\b/i.exec(normalized);
  let requestedTime = null;
  if (time) {
    let hour = Number(time[1]);
    if (time[3] && hour >= 1 && hour <= 12) hour = hour % 12 + (time[3] === 'pm' ? 12 : 0);
    if (hour < 24 && (time[3] || time[2] || hour > 12)) requestedTime = `${String(hour).padStart(2, '0')}:${time[2] || '00'}`;
  }
  const date = /\b(today|tomorrow|tonight|\d{4}-\d{2}-\d{2})\b/.exec(normalized)?.[0] || null;
  return { ...(item ? { item } : {}), quantity: quantityMatch ? Number(numbers[quantityMatch[1]] || quantityMatch[1]) : 1,
    quantity_explicit: !!quantityMatch, requested_time: requestedTime, requested_time_text: time?.[0] || null, requested_date: date };
}
function make(parent, code, text, entities = {}, action) {
  const entry = parents.get(parent);
  return { intent: code || parent, parent, action: action || entry.action, entities, text,
    clarification: entry.clarification, escalation_policy: entry.escalation_policy };
}
const one = (parent, code, text, entities, action) => [make(parent, code, text, entities, action)];

function classifyPart(text) {
  const t = normalizeGuestText(text);
  if (/^(?:(?:start|cancel) verification|verify(?:\s+\d{6})?)\s*[.!]?$/i.test(t)) return one('stay.management', 'stay.verification', text);
  // Follow-up and negation precede item matching so they cannot create a duplicate delivery.
  if (/\b(?:do not|don't|no)\s+(?:clean|cleaning)\b|\b(?:don't|do not) need (?:any )?cleaning\b|\bskip\b.*\bcleaning\b|\bdo not disturb\b|\bdnd\b/.test(t) && !/\bcancel\b/.test(t)) return one('hk.cleaning', 'hk.no_cleaning', text, { ...extractRequestEntities(t), label: 'Do not clean room', cleaning_instruction: 'skip' });
  if (/\b(where (?:is|are)|status|when.*(?:arrive|coming)|how long)\b.*\b(request|asked|ordered|blanket|towel|pillow|delivery|repair)\b/.test(t)) return one('task.follow_up', 'task.status', text, extractRequestEntities(t));
  if (/\b(make (?:it|that)|change (?:it|that) to|instead)\b/.test(t)) return one('task.follow_up', 'task.modify', text, extractRequestEntities(t));
  if (/\b(cancel|no longer need|don't need|do not need)\b/.test(t) && /\b(request|towel|blanket|pillow|delivery|cleaning)\b/.test(t)) return one('task.follow_up', 'task.cancel', text);
  if (/\b(still (?:not|broken)|not fixed|not resolved|same problem|nobody.*(?:fixed|helped)|hasn't arrived|haven't arrived)\b/.test(t)) return one('task.follow_up', 'task.not_completed', text);
  if (/\b(?:towels?|blankets?|pillows?|delivery)\b.*\b(arrived|received|delivered)\b|\b(?:problem|issue) (?:is )?(?:fixed|resolved)\b/.test(t)) return one('task.follow_up', 'task.completed', text);
  if (/\b(extra|additional|rollaway|sofa|spare)\s*[ -]?beds?\b/.test(t)) return one('hk.special_arrangement', 'hk.extra_bed', text, {}, 'reservation_workflow');
  if (/\b(waiting.*(?:hour|long)|staff.*rude|not cleaned properly|wasn't cleaned|dirty room|room.*dirty|room next door.*noisy|refund|speak.*manager)\b/.test(t)) return one('complaint.service', 'complaint.service', text);

  const items = supplyItems.filter(([, , pattern]) => pattern.test(t));
  if (items.length && priceWords.test(t)) return one('info.hotel', 'info.service_policy', text, { item: items[0][0] });
  if (items.length && requestWords.test(t) && !negated.test(t)) {
    const equipmentFailure = fault.test(t) && items.some(([item]) => item === 'heater' || item === 'water');
    if (!equipmentFailure) {
      // Either bedding item satisfies this request; do not order both alternatives.
      const alternative = /\b(duvet|blankets?)\s+or\s+(?:(?:an?|extra|another)\s+)*(duvet|blankets?)\b/.exec(t);
      const alternatives = alternative && [...new Set([alternative[1], alternative[2]].map(item => item.replace(/s$/, '')))];
      const requests = items.filter(([item]) => alternatives?.length !== 2 || !alternatives.includes(item))
        .map(([item, code, , label]) => make('hk.item_request', `hk.${code}`, text,
          { ...extractRequestEntities(t, item), label }, item === 'heater' ? 'create_housekeeping_task' : undefined));
      if (alternatives?.length === 2) requests.unshift(make('hk.item_request', 'hk.extra_bedding', text,
        { ...extractRequestEntities(t, alternatives.join(' or ')), alternatives, label: `Extra ${alternatives.join(' or ')} (either item)` }));
      return requests;
    }
  }
  if (/\b(clean (?:my|the|our) room|room cleaning|cleaning.*(?:room|at)|housekeeping|empty.*bin|trash|rubbish|garbage|spilled|spill)\b/.test(t) && !negated.test(t)) {
    const code = /trash|rubbish|garbage|bin/.test(t) ? 'trash_collection' : /spill/.test(t) ? 'spill_cleanup' : 'room_cleaning';
    return one('hk.cleaning', `hk.${code}`, text, { ...extractRequestEntities(t), label: code.replaceAll('_', ' ') });
  }
  const temperature = /\b(room|water|shower|heating|ac)\b.{0,30}\b(too hot|cold|freezing)\b/.test(t);
  if (fault.test(t) || temperature) {
    const problem = problems.find(([, pattern]) => pattern.test(t));
    if (problem) return one('maintenance.problem', `maintenance.${problem[0]}`, text, { problem: problem[0], label: problem[2] });
  }
  if (/\b(extend|shorten|cancel|amend|modify|change)\b.{0,50}\b(stay|booking|reservation|dates?|guests?)\b|\bstay another night\b/.test(t)) return one('stay.management', 'stay.change', text);
  if (/^book [a-f0-9]{12}$/i.test(t.trim()) || /\b(book|reserve) (?:a |one |new |\d+ )?room\b|\b(new booking|new reservation|room rates?|room prices?|rooms? available|available rooms?|vacancy)\b/.test(t)) return one('booking.new', 'booking.new', text);
  if (/^(?:accept) [a-f0-9]{12}$/i.test(t.trim())) return one('upsell.service', 'upsell.accept', text);
  if (/\b(my|our) (?:reservation|booking|balance|bill|folio|room number)\b|\bdates.*my booking\b/.test(t)) return one('stay.management', 'stay.reservation_details', text);
  if (/\b(invoice|receipt|bill|owe|deposit|charge explanation|split.*bill|payment|incorrect charge)\b/.test(t)) return one('billing.assistance', 'billing.assistance', text);
  if ((negated.test(t) || /\bcancel\b|^no\b/.test(t)) && /\b(wine|champagne|breakfast|parking|spa|upgrade|extras?)\b/.test(t)) return one('fo.assistance', 'fo.assistance', text);
  if (/\b(birthday|anniversary|romantic|honeymoon|flowers?|champagne|prosecco|bubbles|bubles|wine|love package|massage|spa treatment|suite upgrade|room upgrade|late check[ -]?out|early check[ -]?in)\b/.test(t)
    || /\b(add|buy|book|reserve|purchase|upgrade|arrange)\b.*\b(breakfasts?|parking|spa)\b/.test(t)) return one('upsell.service', 'upsell.service', text, { service: t });
  if (/\b(stop|unsubscribe)\b.*\b(messages?|messaging|contact)\b|\b(?:speak|reply|write) (?:in )?(spanish|dutch|french|german|italian)|\b(human|real person)\b/.test(t)) return one('communication.preference', 'communication.preference', text);
  if (/\b(taxi|airport transfer|shuttle|bike rental|rent.*bicycle|city tour)\b/.test(t)) return one('transport.service', 'transport.service', text);
  if (/\b(package|parcel|food delivery)\b/.test(t)) return one('delivery.package', 'delivery.package', text);
  if (/\b(baby cot|baby bed|crib|high chair|babysitting|child services)\b/.test(t)) return one('family.service', 'family.service', text);
  if (/\b(wheelchair|accessibility|assistance getting|mobility|accessible room)\b/.test(t)) return one('accessibility.assistance', 'accessibility.assistance', text);
  if (/\b(laundry|dry cleaning)\b/.test(t)) return one('laundry.service', 'laundry.service', text);
  if (/\b(reception|call me|come to my room|room change|another room|luggage|bags|wake me|wakeup|lost.*watch|lost property|key card)\b/.test(t)) return one('fo.assistance', 'fo.assistance', text);
  if (/\b(room service|reserve.*table|bring.*ice|refill.*minibar)\b/.test(t)) return one('fb.service', 'fb.service', text);
  if (/\b(menu|breakfast|bar hours|bar close|gluten|allerg|nuts|dietary)\b/.test(t)) return one('fb.information', 'fb.information', text);
  if (/\b(recommend|attractions|metro|shopping|weather|rain|what.*see.*city|how.*airport)\b/.test(t)) return one('concierge.recommendation', 'concierge.recommendation', text);
  if (/\b(wi-?fi|password|gym|pool|spa|parking|park|pets|smoking|checkout|check[ -]out|check[ -]in|lobby|ev charging|electric car|tv|television|remote|thermostat|safe)\b/.test(t)) return one('info.hotel', 'info.hotel', text);
  if (/^(?:hi|hello|hey|good (?:morning|evening)|thanks|thank you|ok|okay)[!.\s]*$/i.test(t)) return one('conversation.social', /thank/.test(t) ? 'conversation.thanks' : 'conversation.greeting', text);
  const exact = guestIntentRegistry.parents.flatMap(parent => parent.specific_intents.map(child => ({ parent, child })))
    .find(({ child }) => normalizeGuestText(child.example).replace(/[.!?]+$/, '') === t.replace(/[.!?]+$/, ''));
  if (exact) return one(guestIntentRegistry.workflow_aliases[exact.child.code] || exact.parent.code, exact.child.code, text);
  return one('conversation.clarification', 'conversation.unknown', text);
}

export function classifyGuestIntent(messageText, { history = [], guestContext } = {}) {
  const text = normalizeGuestText(messageText);
  // The full message is checked before splitting; no operational branch may hide a hazard.
  let intents;
  if (/\b(smoke|fire|sparks?|sparking|burning smell|gas (?:smell|leak)|smell (?:of )?gas|unconscious|not breathing|threatening|weapon|intruder|someone entered|flooding)\b/.test(text)) intents = one('emergency.incident', 'emergency.incident', messageText);
  else if (/\b(?:someone.*(?:trying|open).*door|door.*(?:doesn't|does not|won't|will not).*lock)\b/.test(text)) intents = one('safety.concern', 'safety.concern', messageText);
  else {
    // Keep clock/name/room modifiers on the original message. Splits are only requests, never instructions.
    const parts = text.split(/\s*(?:;|\n|,?\s+and\s+|,\s*(?=(?:can|please|bring|my|the|i|\d+|one|two|three|four|five)\b))\s*/i).filter(Boolean);
    const classified = parts.map(part => {
      const bareItem = supplyItems.some(([, , pattern]) => pattern.test(part)) && !/\b(i|my|is|was|not|don't|do not|cost|price|where|when)\b/.test(part);
      return classifyPart(requestWords.test(text) && bareItem ? `please ${part}` : part);
    });
    const full = classifyPart(text);
    const candidates = classified.flat();
    const substantive = candidates.filter(i => !['conversation.clarification', 'conversation.social'].includes(i.parent));
    intents = substantive.length > 1 ? candidates : full;
    if (intents.length === 1 && intents[0].intent === 'conversation.unknown') {
      // Only a short answer to the immediately preceding commercial question can continue it.
      const recent = history.filter(m => !m.createdAt || Date.now() - +new Date(m.createdAt) < 30 * 60000).slice(-3);
      if (recent.at(-1)?.author === 'guest' && normalizeGuestText(recent.at(-1).body) === text) recent.pop();
      const last = recent.at(-1);
      if (last?.author === 'ai' && text.length < 240 && !text.includes('?')) {
        if (/which product, quantity and consumption date|accept [a-f0-9]{12}/i.test(last.body) && /^(?:\d|one|two|three|tomorrow|today|yes|the first|the second)/i.test(text)) intents = one('upsell.service', 'upsell.continuation', messageText);
        else if (/for (?:this|the) new booking|booking quote [a-f0-9]{12}/i.test(last.body)) intents = one('booking.new', 'booking.continuation', messageText);
      }
    }
  }
  const distinct = [...new Map(intents.map(i => [`${i.intent}:${i.entities.item || i.entities.problem || ''}`, i])).values()];
  const conflictingQuantities = intents.some(i => intents.some(other => other !== i && other.intent === i.intent && other.entities.item === i.entities.item && other.entities.quantity !== i.entities.quantity));
  const executable = distinct.every(i => ['create_housekeeping_task', 'create_maintenance_task'].includes(i.action));
  const unclearTime = distinct.find(i => i.entities.requested_time_text && !i.entities.requested_time);
  const invalidQuantity = distinct.some(i => i.entities.quantity_explicit && (i.entities.quantity < 1 || i.entities.quantity > 9));
  const unclearCleaningDate = distinct.some(i => i.intent === 'hk.no_cleaning' && /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|next|until|every|rest of|during)\b/.test(normalizeGuestText(i.text)));
  const ambiguous = unclearCleaningDate || invalidQuantity || conflictingQuantities || !!unclearTime || distinct.some(i => i.intent === 'conversation.unknown') || distinct.length > 5 || (distinct.length > 1 && !executable);
  return { version: guestIntentRegistry.version, intent: distinct.length > 1 ? 'conversation.multiple_intents' : distinct[0].intent,
    intents: distinct, action: ambiguous ? 'clarify' : distinct.length > 1 ? 'create_multiple_tasks' : distinct[0].action,
    needs_clarification: ambiguous, guest_context: guestContext?.verified === true ? { verified: true, room: guestContext.room || null } : { verified: false, room: null },
    clarification: unclearCleaningDate ? 'Which date should Housekeeping skip cleaning? Please say today, tomorrow, or a date in YYYY-MM-DD format.' : invalidQuantity ? 'Please confirm how many items you need. Front Office can help with bulk requests.' : unclearTime ? `For your request ${unclearTime.entities.requested_time_text}, could you specify the time with AM or PM?` : conflictingQuantities ? 'How many of that item do you need in total?' : distinct.length > 1 ? 'I see more than one request. Could you confirm the items or problems you want help with?' : distinct[0].clarification };
}

export const isOperationalIntent = plan => !plan.needs_clarification && plan.intents.every(i => ['create_housekeeping_task', 'create_maintenance_task'].includes(i.action));
export const allowsPmsIntent = plan => !plan.needs_clarification && plan.intents.length === 1 && ['catalogue_workflow', 'booking_workflow', 'reservation_workflow'].includes(plan.action);
