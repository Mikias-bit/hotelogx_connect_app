export const defaultTechnicalRouting = Object.freeze({ remote_batteries: 'Housekeeping', lamp_check: 'Housekeeping', tv_help: 'Front Office', wifi_help: 'Front Office', housekeepingAvailable: true });
export const technicalCategories = ['remote_batteries', 'lamp_check', 'tv_help', 'wifi_help'];
export function technicalSettings(value = {}) {
  const result = { ...defaultTechnicalRouting };
  for (const key of technicalCategories) if (['Housekeeping', 'Front Office'].includes(value?.[key])) result[key] = value[key];
  if (typeof value?.housekeepingAvailable === 'boolean') result.housekeepingAvailable = value.housekeepingAvailable;
  return result;
}
export function routeTechnicalRequest(text, settings) {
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
  const department = config[category] === 'Housekeeping' && !config.housekeepingAvailable ? 'Front Office' : config[category];
  const guidance = { remote_batteries: 'Check remote operation and batteries. Transfer to Maintenance if unresolved.', lamp_check: 'Check ordinary controls and the plug only if safe. Replace an accessible bulb only if hotel policy permits. Do not repair electrical fittings. Transfer to Maintenance if unresolved.', tv_help: 'Help with TV controls and input selection. Transfer to Maintenance if unresolved.', wifi_help: 'Help with Wi-Fi access and basic connection steps. Transfer to Maintenance if unresolved.' }[category];
  return { category, department, priority: 'Normal', guidance };
}
