// Usta's VAT suggestion rule, the one place it lives (menu draft as text or photo, single product proposals).
// The owner's word of 03.11.2026: "Speisen sind immer 7 % mittlerweile, 19 % nur Getränke und Getränke mit Milch
// über 75 % auch 7 %" - food 7 % (eat-in included), drinks 19 %, milk drinks with at least 75 % milk 7 % (Ayran,
// Milchkaffee/Latte); when a drink's milk share is unclear, Usta asks instead of guessing. Only a suggestion: the
// stored rate of existing products is never changed here, and the person accepts each proposal.

export const MILK_DRINK_MIN_SHARE = 75;

// The rule as prompt text, built on MILK_DRINK_MIN_SHARE: the only form of the rule, used verbatim by every Usta prompt
// that suggests VAT; no code classifies items itself.
export const VAT_RULE_TEXT =
  `MwSt.-Vorschlag: Speisen immer 7 % (auch zum Essen vor Ort), Getränke 19 %, Milchgetränke mit mindestens ${MILK_DRINK_MIN_SHARE} % Milch 7 % (z. B. Ayran, Milchkaffee, Latte macchiato); ist der Milchanteil eines Getränks unklar (z. B. Kakao, Milchshake), lass taxRate weg und schreib die Frage nach dem Milchanteil in taxNote.`;
