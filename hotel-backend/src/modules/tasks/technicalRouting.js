export const defaultTechnicalRouting = Object.freeze({ remote_batteries: 'Housekeeping', lamp_check: 'Housekeeping', tv_help: 'Front Office', wifi_help: 'Front Office', housekeepingAvailable: true });
export const technicalCategories = ['remote_batteries', 'lamp_check', 'tv_help', 'wifi_help'];
export const scheduledDepartments = ['Housekeeping', 'Maintenance'];
export const defaultDepartmentHours = () => ({ enabled: false, start: '08:00', end: '17:00', days: [0, 1, 2, 3, 4, 5, 6] });
export function technicalSettings(value = {}) {
  const result = { ...defaultTechnicalRouting };
  for (const key of technicalCategories) if (['Housekeeping', 'Maintenance', 'Front Office'].includes(value?.[key])) result[key] = value[key];
  if (typeof value?.housekeepingAvailable === 'boolean') result.housekeepingAvailable = value.housekeepingAvailable;
  result.departmentHours = Object.fromEntries(scheduledDepartments.map(department => [department, { ...defaultDepartmentHours(), ...value?.departmentHours?.[department] }]));
  result.availabilityOverrides = value?.availabilityOverrides || {};
  return result;
}
export function departmentAvailable(department, settings, timezone = 'Europe/Brussels', now = new Date()) {
  if (!scheduledDepartments.includes(department)) return true;
  const config = technicalSettings(settings), override = config.availabilityOverrides[department];
  if (override && +new Date(override.until) > +now) return override.available;
  const hours = config.departmentHours[department];
  if (!hours.enabled) return department !== 'Housekeeping' || config.housekeepingAvailable;
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const part = name => parts.find(p => p.type === name).value;
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(part('weekday'));
  const time = `${part('hour')}:${part('minute')}`;
  // An overnight shift belongs to the day on which it starts.
  if (hours.start >= hours.end) return (hours.days.includes(day) && time >= hours.start) || (hours.days.includes((day + 6) % 7) && time < hours.end);
  return hours.days.includes(day) && time >= hours.start && time < hours.end;
}
export function deliveryDepartment(settings, timezone, now) {
  return departmentAvailable('Housekeeping', settings, timezone, now) ? 'Housekeeping' : 'Front Office';
}
export function routeTechnicalRequest(text, settings, timezone, now) {
  const config = technicalSettings(settings);
  // Dangerous faults and substantive repairs always override simple-check routing.
  if (/\b(smoke|fire|sparks?|sparking|burning smell|smell of (?:gas|burning)|gas (?:smell|leak)|exposed wir(?:e|es|ing)|electric shock|flood(?:ing)?)\b/i.test(text)) return { category: 'hazard', department: 'Maintenance', priority: 'Urgent', guidance: 'Urgent safety assessment. Front Office must review immediately.', urgent: true };
  if (/\b(ac|air condition(?:ing|er)?|heating|hvac|thermostat|leak(?:ing)?|plumbing|drain|clogged|toilet|pipe|socket|wiring|electricity|power outage|broken glass|shattered|lock|keycard|safe)\b/i.test(text)) return { category: 'repair', department: 'Maintenance', priority: 'High', guidance: 'Technical inspection required.' };
  let category;
  if (/\b(remote|batter(?:y|ies))\b/i.test(text)) category = 'remote_batteries';
  else if (/\b(lamp|bulb|light)\b/i.test(text)) category = 'lamp_check';
  else if (/\b(tv|television|channels)\b/i.test(text)) category = 'tv_help';
  else if (/\b(wi-?fi|internet|connection)\b/i.test(text)) category = 'wifi_help';
  if (!category) return { category: 'repair', department: 'Maintenance', priority: 'High', guidance: 'Technical inspection required.' };
  let department = config[category];
  if (!departmentAvailable(department, config, timezone, now)) department = department === 'Maintenance' ? deliveryDepartment(config, timezone, now) : 'Front Office';
  const guidance = { remote_batteries: 'Check remote operation and batteries. Transfer to Maintenance if unresolved.', lamp_check: 'Check ordinary controls and the plug only if safe. Replace an accessible bulb only if hotel policy permits. Do not repair electrical fittings. Transfer to Maintenance if unresolved.', tv_help: 'Help with TV controls and input selection. Transfer to Maintenance if unresolved.', wifi_help: 'Help with Wi-Fi access and basic connection steps. Transfer to Maintenance if unresolved.' }[category];
  return { category, department, priority: 'Normal', guidance };
}
