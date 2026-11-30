import {
  answerKey,
  autoAcceptEnabled,
  matchesReference,
  normalizeAnswer,
  numericForm,
  sameAnswer,
} from './answer-matching';

describe('normalizeAnswer', () => {
  it('ignores case and the spacing around the answer', () => {
    expect(normalizeAnswer('  Наполеон  ')).toBe('наполеон');
    expect(normalizeAnswer('НАПОЛЕОН')).toBe('наполеон');
  });

  it('collapses the double space nobody sees', () => {
    expect(normalizeAnswer('война  и   мир')).toBe('война и мир');
  });

  it('treats ё and е as one letter', () => {
    expect(normalizeAnswer('Пётр')).toBe(normalizeAnswer('Петр'));
    expect(normalizeAnswer('ёлка')).toBe('елка');
  });

  it('folds the invisible spaces that arrive with pasted text', () => {
    // A non-breaking space, a thin space and a narrow no-break space. On
    // screen these are indistinguishable from an ordinary space, so a person
    // can never be asked to judge the difference.
    expect(normalizeAnswer('война и мир')).toBe('война и мир');
    expect(normalizeAnswer('300 000')).toBe('300 000');
  });

  it('drops punctuation at the edges and keeps it inside', () => {
    expect(normalizeAnswer('«Война и мир»')).toBe('война и мир');
    expect(normalizeAnswer('наполеон.')).toBe('наполеон');
    expect(normalizeAnswer('наполеон!!!')).toBe('наполеон');
    expect(normalizeAnswer('(наполеон)')).toBe('наполеон');
    expect(normalizeAnswer("д'артаньян")).toBe("д'артаньян");
  });

  it('treats a hyphen between words as a space', () => {
    // One answer to any judge, and two different strings today.
    expect(normalizeAnswer('Нью-Йорк')).toBe(normalizeAnswer('нью йорк'));
    expect(normalizeAnswer('кто-то')).toBe('кто то');
  });

  it('survives nothing at all', () => {
    expect(normalizeAnswer('')).toBe('');
    expect(normalizeAnswer('   ')).toBe('');
    expect(normalizeAnswer(null)).toBe('');
    expect(normalizeAnswer(undefined)).toBe('');
    expect(normalizeAnswer('...')).toBe('');
  });
});

describe('numericForm', () => {
  it('removes the separators between digit groups', () => {
    // The case from the plan: one answer for a person, four strings for a
    // comparison.
    expect(numericForm('300000')).toBe('300000');
    expect(numericForm('300 000')).toBe('300000');
    expect(numericForm('300 000')).toBe('300000');
    expect(numericForm("300'000")).toBe('300000');
    expect(numericForm('1 000 000')).toBe('1000000');
  });

  it('drops leading zeros without touching the digits', () => {
    expect(numericForm('007')).toBe('7');
    expect(numericForm('0')).toBe('0');
    expect(numericForm('000')).toBe('0');
  });

  it('keeps every digit of a long number', () => {
    // Done on the string, not through Number(), which loses digits past the
    // sixteenth. A population or a distance in metres must come back whole.
    expect(numericForm('12345678901234567890')).toBe('12345678901234567890');
  });

  it('reads a decimal comma the way it is written in Russian', () => {
    expect(numericForm('3,5')).toBe('3.5');
    expect(numericForm('3.5')).toBe('3.5');
    expect(numericForm('3,50')).toBe('3.5');
    expect(numericForm('3.50')).toBe('3.5');
  });

  it('handles a negative number', () => {
    expect(numericForm('-273')).toBe('-273');
    expect(numericForm('-273,15')).toBe('-273.15');
    expect(numericForm('+5')).toBe('5');
    expect(numericForm('-0')).toBe('0');
  });

  it.each([['300.000'], ['1,500'], ['300.000,50'], ['1.000']])(
    'refuses to guess what %p means',
    (value) => {
      // Three hundred thousand to a German, three to an American. There is no
      // reading that is right for everyone, so this stays text and the host
      // decides — which is what happens today in any case.
      expect(numericForm(value)).toBeNull();
    },
  );

  it('still reads a decimal that cannot be a thousands group', () => {
    // A thousands group is exactly three digits, so anything else after the
    // separator is unambiguous and must keep working.
    expect(numericForm('3.1415')).toBe('3.1415');
    expect(numericForm('3,1415')).toBeNull(); // a comma that long stays unread
    expect(numericForm('0.5')).toBe('0.5');
  });

  it('is not a number when anything else is attached', () => {
    expect(numericForm('5 кг')).toBeNull();
    expect(numericForm('триста тысяч')).toBeNull();
    expect(numericForm('№5')).toBeNull();
    expect(numericForm('')).toBeNull();
    expect(numericForm('1 2 3 раза')).toBeNull();
  });
});

describe('answerKey', () => {
  it('is the same key for every spelling of one number', () => {
    const keys = new Set(['300000', '300 000', '300 000', " 300'000 ", '300000.'].map(answerKey));
    expect(keys.size).toBe(1);
  });

  it('keeps the minus sign that the text rule would have eaten', () => {
    // Edge punctuation is stripped from text, and a leading minus is edge
    // punctuation. −273 is an answer somebody will give.
    expect(answerKey('-273')).toBe('-273');
    expect(answerKey('-273')).not.toBe(answerKey('273'));
  });

  it('falls back to the text rule for everything else', () => {
    expect(answerKey('  Пётр Первый ')).toBe('петр первый');
  });
});

describe('sameAnswer', () => {
  it('is true for the same answer typed differently', () => {
    expect(sameAnswer('Наполеон', 'наполеон ')).toBe(true);
    expect(sameAnswer('Пётр', 'Петр')).toBe(true);
    expect(sameAnswer('300 000', '300000')).toBe(true);
  });

  it('is false for different answers', () => {
    expect(sameAnswer('Наполеон', 'Кутузов')).toBe(false);
    expect(sameAnswer('300', '3000')).toBe(false);
    expect(sameAnswer('Наполеон', 'Наполеон Бонапарт')).toBe(false);
  });

  it('never matches an empty answer, not even another empty one', () => {
    // The rows written for players who said nothing are empty. A question
    // whose reference answer was left blank must not hand out points for
    // silence — and this is the line that stops it.
    expect(sameAnswer('', '')).toBe(false);
    expect(sameAnswer('   ', '')).toBe(false);
    expect(sameAnswer('наполеон', '')).toBe(false);
    expect(sameAnswer('', 'наполеон')).toBe(false);
    expect(sameAnswer('...', '!!!')).toBe(false);
  });
});

describe('matchesReference', () => {
  it('accepts a match against any one of the question\'s references', () => {
    expect(matchesReference('наполеон', ['Napoleon', 'Наполеон'])).toBe(true);
    expect(matchesReference('Napoleon', ['Napoleon', 'Наполеон'])).toBe(true);
  });

  it('does not accept a near miss', () => {
    expect(matchesReference('Бонапарт', ['Наполеон'])).toBe(false);
  });

  it('accepts nothing when the question has no reference answer', () => {
    expect(matchesReference('наполеон', [])).toBe(false);
    expect(matchesReference('наполеон', ['', null, undefined])).toBe(false);
  });
});

describe('autoAcceptEnabled', () => {
  it('is on unless it is switched off', () => {
    expect(autoAcceptEnabled({})).toBe(true);
    expect(autoAcceptEnabled({ AUTO_ACCEPT_EXACT: '1' })).toBe(true);
    expect(autoAcceptEnabled({ AUTO_ACCEPT_EXACT: 'true' })).toBe(true);
  });

  it.each([['0'], ['false'], ['off'], ['no'], ['OFF'], [' 0 ']])(
    'is off when the environment says %p',
    (value) => {
      // The one thing that must work without waiting for a deploy.
      expect(autoAcceptEnabled({ AUTO_ACCEPT_EXACT: value })).toBe(false);
    },
  );
});
