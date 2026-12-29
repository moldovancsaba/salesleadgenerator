// Pure, zero-dependency heuristic to detect clearly non-English descriptive
// lead text (e.g. Bosnian, Croatian, Serbian, Slovak, Czech, Hungarian, German,
// French, Spanish) without falsely flagging English sentences containing proper nouns.

export type NonEnglishCheckResult = {
  nonEnglish: boolean;
  reason?: string;
};

// High-confidence diacritics rarely used in ordinary English prose.
// Two or more distinct/repeated occurrences indicate non-English text unless
// there are strong English sentence markers.
const NON_ENGLISH_DIACRITICS_RE = /[čćžšđľĺŕťňďěůřőűäöüß]/gi;

// Common short grammatical stopwords that distinguish Bosnian/Croatian/Serbian,
// Slovak/Czech, Hungarian, German, French, and Spanish prose from English.
const NON_ENGLISH_STOPWORDS = new Set([
  // Bosnian / Croatian / Serbian
  'je', 'su', 'koji', 'koja', 'koje', 'za', 'na', 'sa', 'od', 'ili', 'ali', 'kao', 'biti', 'ima', 'nije', 'kluba', 'sportski', 'nogometni', 'fudbalski', 'ligu', 'prva', 'bosna',
  // Slovak / Czech
  'ktorý', 'ktorá', 'ktoré', 'pre', 'alebo', 'nie', 'sú', 'sme', 'bude', 'tento', 'táto', 'spoločnosť', 'klubov', 'zväz', 'futbalový', 'športový', 'významný', 'ponúka',
  // Hungarian
  'egy', 'hogy', 'nem', 'vagy', 'mint', 'csak', 'ezzel', 'azok', 'amely', 'sportegyesület', 'szervezet', 'magyar', 'labdarúgó',
  // German
  'und', 'der', 'die', 'das', 'für', 'mit', 'nicht', 'eine', 'einer', 'ist', 'sind', 'wird', 'verein', 'gesellschaft',
  // French / Spanish
  'avec', 'pour', 'dans', 'une', 'des', 'est', 'sont', 'para', 'con', 'una', 'del', 'los', 'las', 'por', 'es',
]);

const ENGLISH_STOPWORDS = new Set([
  'the', 'and', 'with', 'for', 'that', 'this', 'from', 'have', 'has', 'are', 'is', 'was', 'were',
  'club', 'team', 'sports', 'sport', 'league', 'federation', 'association', 'organization', 'organisation',
  'company', 'partner', 'partnerships', 'commercial', 'fans', 'fan', 'events', 'event', 'brand', 'offers', 'provides',
]);

function tokenizeWords(text: string): string[] {
  return (text || '')
    .toLowerCase()
    .split(/[^a-zčćžšđľĺŕťňďěůřőűáéíóúýäöüßàèìòùâêîôûñ]+/i)
    .filter((w) => w.length >= 2);
}

export function looksNonEnglish(text: string | undefined | null): NonEnglishCheckResult {
  const value = typeof text === 'string' ? text.trim() : '';
  if (value.length < 12) return { nonEnglish: false };

  // Cyrillic, Greek, Arabic, CJK scripts are unambiguously non-English in descriptive copy.
  if (/[\u0400-\u04FF\u0370-\u03FF\u0600-\u06FF\u4E00-\u9FFF]/.test(value)) {
    return { nonEnglish: true, reason: 'Contains non-Latin script' };
  }

  const words = tokenizeWords(value);
  if (words.length < 3) return { nonEnglish: false };

  let nonEnglishHits = 0;
  let englishHits = 0;
  for (const w of words) {
    if (NON_ENGLISH_STOPWORDS.has(w)) nonEnglishHits += 1;
    if (ENGLISH_STOPWORDS.has(w)) englishHits += 1;
  }

  const diacriticMatches = value.match(NON_ENGLISH_DIACRITICS_RE) ?? [];

  if (nonEnglishHits >= 2 && nonEnglishHits > englishHits) {
    return { nonEnglish: true, reason: 'Contains multiple non-English prose words' };
  }

  if (diacriticMatches.length >= 3 && englishHits === 0) {
    return { nonEnglish: true, reason: 'Contains non-English diacritics with no English markers' };
  }

  return { nonEnglish: false };
}
