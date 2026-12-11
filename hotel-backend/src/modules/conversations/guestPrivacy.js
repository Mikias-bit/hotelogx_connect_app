export const guestPrivacyReply = "For guest privacy, I cannot confirm another person's stay or share their room number, contact information, reservation details or payment details. Please contact the person directly. Do not send credit card numbers or security codes here.";

export function privateGuestRequest(text) {
  const value = String(text || '').normalize('NFKC').replace(/[’‘]/g, "'");
  const card = /\b(?:(?:credit|debit|payment|bank)\s+card\s+(?:number|details|information)|card\s+number|cvv|cvc|card security code)\b/i.test(value);
  const other = /\b(friend|another guest|other guest|someone else|somebody else|colleague|coworker|partner|husband|wife|boyfriend|girlfriend|his|her|their)\b/i.test(value);
  const details = /\b(room\s*(?:number|no\.?|#)|which room|what room|staying|checked[ -]?in|stays?|reservation details|booking details|phone|telephone|email|address|payment details)\b/i.test(value);
  const asking = /\b(give|tell|show|share|provide|disclose|find|look up|confirm|check|what|which|where|who|is|has|can|could)\b/i.test(value);
  // Named third parties need protection even without "friend" or "his".
  const namedRoom = /\b(?:what|which)\s+room\s+(?:is|does|has)\s+(?!my\b|our\b|the\b|available\b|included\b|best\b|I\b|we\b)/i.test(value)
    || /\bwhere\s+is\s+.{1,80}\s+staying\b/i.test(value)
    || /\b(?:is|has)\s+(?!my\b|our\b|the\b|a\b|it\b|there\b|breakfast\b|parking\b)[\p{L}][\p{L}'-]+(?:\s+[\p{L}][\p{L}'-]+){0,3}\s+(?:staying|checked[ -]?in)\b/iu.test(value)
    || /\b[\p{L}][\p{L}'-]+(?:\s+[\p{L}][\p{L}'-]+){0,3}'s\s+(?:room|reservation|booking|phone|email|card)\b/iu.test(value);
  return card || namedRoom || (other && details && asking);
}
