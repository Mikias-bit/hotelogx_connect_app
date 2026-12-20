// Work only on the newly authored email, not the quoted request in an old thread.
export function guestMessageText(text, channel) {
  const value = String(text || '').replace(/\r\n/g, '\n');
  if (channel !== 'email') return value;
  const lines = value.split('\n');
  const kept = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*>/.test(line) || /^\s*-{2,}\s*(?:Original Message|Forwarded message)/i.test(line)
      || /^\s*On\s.+wrote:\s*$/i.test(line)
      || (/^\s*From:\s/i.test(line) && lines.slice(i + 1, i + 7).some(l => /^\s*(?:Sent|Date|To|Subject):/i.test(l)))
      || /^--\s*$/.test(line)) break;
    kept.push(line);
  }
  return kept.join('\n').trim();
}
