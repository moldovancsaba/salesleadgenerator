import { describe, expect, it } from 'vitest';
import { looksNonEnglish } from '../../lib/english-check';

describe('looksNonEnglish', () => {
  it('flags Bosnian and Slovak value propositions', () => {
    expect(
      looksNonEnglish('Fudbalski klub koji se takmiči u prvoj ligi i ima snažnu podršku navijača za sponzorstva.').nonEnglish
    ).toBe(true);
    expect(
      looksNonEnglish('Futbalový klub, ktorý ponúka komerčné partnerstvá pre významný región na Slovensku.').nonEnglish
    ).toBe(true);
    expect(
      looksNonEnglish('Фудбалски клуб са великом базом навијача').nonEnglish
    ).toBe(true);
  });

  it('does not flag English prose that contains proper nouns with diacritics', () => {
    expect(
      looksNonEnglish('ŠK Slovan Bratislava is a professional football club competing in the top league with strong commercial partnerships.').nonEnglish
    ).toBe(false);
    expect(
      looksNonEnglish('Regional sports club with a growing stadium audience and active sponsorship inventory.').nonEnglish
    ).toBe(false);
  });
});
