/**
 * When two answers are the same answer.
 *
 * Nothing in the project compared an answer with anything until now: the host
 * read every player's text and decided by hand, which is eight decisions for
 * eight people who typed the same word. Everything here exists to answer one
 * question — "is this the same answer as that?" — in one place, so that the
 * host's screen can group identical answers together and an answer that
 * matches the reference exactly can be accepted without a human.
 *
 * Two rules shape all of it.
 *
 * It must be explainable to a player. "Your answer matched the reference
 * character for character once case and spacing were set aside" is something
 * a person accepts. "Our similarity measure returned 0.82" is not, which is
 * why there is no fuzzy matching here and no thresholds to tune.
 *
 * It may only ever accept, never reject. A wrong automatic acceptance is
 * visible to the host in the list and undone with one click. A wrong
 * automatic rejection takes a point from someone who answered correctly, and
 * nobody notices until later. So every judgement call below is settled in the
 * direction of matching, and refusing to match simply hands the answer back
 * to the host — which is where it is today anyway.
 */

/** ё and е are the same letter for this purpose, in both directions of typing. */
const YO = /ё/g;

/**
 * A hyphen between words is a spelling choice, not a different answer:
 * "нью-йорк" and "нью йорк" are one answer to any human judge. Folding it to
 * a space can only ever merge two spellings of the same thing or accept an
 * answer a judge would have accepted, which is the safe direction.
 */
const INNER_DASHES = /[-‐-―]/g;

/** Punctuation that carries no meaning at the edges of an answer. */
const EDGES = /^[\s.,!?;:…"'«»„“”‘’()\[\]{}\-‐-―]+|[\s.,!?;:…"'«»„“”‘’()\[\]{}\-‐-―]+$/g;

/**
 * Case, spacing and ё — the part that is beyond argument.
 *
 * NFKC does more of this than it looks: it folds a non-breaking space, a thin
 * space and a narrow no-break space to an ordinary space, and full-width
 * digits to ordinary ones. Those are exactly the characters that arrive when
 * somebody pastes a number out of a web page, and they are invisible on
 * screen — the player and the host see identical text and the comparison
 * disagrees. That is the kind of difference a person should never be asked to
 * adjudicate.
 */
function basicClean(text: unknown): string {
  return String(text ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(YO, 'е')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The comparable form of an answer: what is compared and what answers are
 * grouped by.
 */
export function normalizeAnswer(text: unknown): string {
  return basicClean(text)
    .replace(INNER_DASHES, ' ')
    .replace(/\s+/g, ' ')
    .replace(EDGES, '')
    .trim();
}

/**
 * The canonical form of an answer that is a number, or null if it is not one.
 *
 * Numbers need their own rule because `300000`, `300 000`, `300 000` (with a
 * non-breaking space) and `300'000` are one answer to a person and four
 * different strings to a comparison. They are handled separately, named case
 * by named case in the tests, rather than folded into the text rule — a
 * number is the one place where a careless normalization changes the meaning
 * of the answer rather than its spelling.
 *
 * What is deliberately NOT treated as a number:
 *
 *   - A full stop or a comma with three or more digits after it. `300.000`
 *     is three hundred thousand to a German and three to an American, and
 *     `1,500` is one and a half to a Russian and fifteen hundred to an
 *     Englishman. There is no reading of such a string that is right for
 *     everyone, so it is left to the host, who can see the question.
 *   - Numbers written out in words. "триста тысяч" and `300000` are the same
 *     answer and this does not know it. Teaching it to would mean a parser
 *     for Russian numerals, and the host accepting the answer once — step 3
 *     of the plan, where the question remembers the variant — is both cheaper
 *     and more honest.
 *   - Anything with a unit attached: `5 кг` is text, and compared as text.
 */
export function numericForm(text: unknown): string | null {
  // Group separators are only separators between two digits. A space
  // anywhere else means this is not a single number.
  const compact = basicClean(text).replace(/(?<=\d)[\s'’` ]+(?=\d)/g, '');

  // A decimal comma, as it is written in Russian — but only where it cannot
  // be a thousands separator.
  const dotted = compact.replace(/^([+-]?\d+),(\d{1,2})$/, '$1.$2');

  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(dotted);
  if (!match) return null;

  const [, rawSign, rawWhole, rawFraction] = match;

  // Exactly three digits after the separator is the ambiguous case, and the
  // only one: a thousands group is always exactly three digits long, so
  // `3.1415` can only be a decimal, while `300.000` is three hundred
  // thousand to a German and three to an American. Refusing just this one
  // shape hands `300.000` back to the host and keeps every unambiguous
  // decimal working.
  if (rawFraction?.length === 3) return null;

  // Done on the string rather than through Number(), which silently loses
  // digits past the sixteenth: a year, a population or a distance in metres
  // must survive this untouched.
  const whole = rawWhole.replace(/^0+(?=\d)/, '');
  const fraction = (rawFraction ?? '').replace(/0+$/, '');
  const digits = fraction ? `${whole}.${fraction}` : whole;
  const sign = rawSign === '-' && /[1-9]/.test(digits) ? '-' : '';

  return `${sign}${digits}`;
}

/**
 * The key an answer is grouped and compared by.
 *
 * The numeric form is tried first and on the lightly cleaned text, because
 * the text rule throws away a leading minus along with the other edge
 * punctuation — and −273 is an answer somebody will give.
 */
export function answerKey(text: unknown): string {
  const base = basicClean(text);
  const numeric = numericForm(base);
  return numeric !== null ? numeric : normalizeAnswer(text);
}

/**
 * Whether these two are the same answer.
 *
 * An empty answer matches nothing, including another empty answer. The empty
 * rows written for players who said nothing must never match a question whose
 * reference answer was left blank — that would hand out points for silence.
 */
export function sameAnswer(a: unknown, b: unknown): boolean {
  const key = answerKey(a);
  return key !== '' && key === answerKey(b);
}

/**
 * Whether an answer may be accepted without a human.
 *
 * `references` are every reference answer the question has — one per language
 * today, and the variants the host has taught it once step 3 of the plan is
 * built. Any one of them matching is enough.
 */
export function matchesReference(answerText: unknown, references: unknown[]): boolean {
  return references.some((reference) => sameAnswer(answerText, reference));
}

/** The reason code automatic acceptance is recorded under. */
export const EXACT_MATCH_REASON = 'EXACT_MATCH';

/**
 * Whether automatic acceptance is switched on.
 *
 * A kill switch rather than a feature flag: this changes what happens during
 * a live match, and the one thing that must be possible without waiting for a
 * deploy is turning it off. Default on, because the point of it is that the
 * host stops ruling on answers nobody could disagree about.
 */
export function autoAcceptEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.AUTO_ACCEPT_EXACT ?? '').trim().toLowerCase();
  return !['0', 'false', 'off', 'no'].includes(raw);
}
