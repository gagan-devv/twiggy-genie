import { describe, expect, it } from 'vitest';
import {
  WORD_LISTS,
  extractTurnConstraints,
  isExplicitCancellation,
  isExplicitConfirmation,
} from '../src/constraints.js';

const MESSAGE_LENGTH = 2000; // the longest message that the chat route accepts
const LIMIT_MS = 250; // measured: under 50; generous, so that a busy machine does not fail the test
const HEADS = ['i am allergic to ', 'i am not allergic to egg ', 'no ', ''];
/** Words that the rules look for outside the lists, and rows of words that make them work hardest. */
const MORE_WORDS = [
  ', ', '.', '\n', '? ', 'x', '1', '100', '₹', '%', '&', 'a1', '1k', 'am to', 'i am to egg', 'my wife is', 'my son cant eat them',
  'makes me sick', 'is fine', 'are not allowed', 'there are no', 'to my list', 'nahi hai', 'cancel nahi', 'order now', 'not, egg',
  'want egg', 'i understand', 'the total is over 2000', 'jain dish',
];
const READERS = { extractTurnConstraints, isExplicitConfirmation, isExplicitCancellation };

const listsOfWord = new Map<string, number[]>();
WORD_LISTS.forEach((list, at) => {
  for (const word of list.keys()) listsOfWord.set(word, [...(listsOfWord.get(word) ?? []), at]);
});
const allWords = [...listsOfWord.keys(), ...MORE_WORDS];
/** One word for each set of lists: the rules cannot tell the others of that set apart. */
const oneOfEachKind = [
  ...new Map([...listsOfWord].map(([word, lists]) => [`${lists.join()} ${word.split(' ').length}`, word])).values(),
  ...MORE_WORDS,
];

/** The readers that are too slow for `head` followed by `filling` over and over, with the best time of three. */
function slowReaders(head: string, filling: string): string[] {
  const message = (head + `${filling} `.repeat(MESSAGE_LENGTH)).slice(0, MESSAGE_LENGTH);
  return Object.entries(READERS).flatMap(([name, read]) => {
    let best = Infinity;
    for (let run = 0; run < 3 && best > LIMIT_MS; run++) {
      const start = performance.now();
      read(message);
      best = Math.min(best, performance.now() - start);
    }
    return best > LIMIT_MS ? [`${name}: ${head}| ${filling}: ${Math.round(best)} ms`] : [];
  });
}

describe('no message of 2000 characters is slow to read', () => {
  it.each(HEADS)('%j and any one word', (head) => {
    expect(allWords.length).toBeGreaterThan(700);
    expect(allWords.flatMap((word) => slowReaders(head, word))).toEqual([]);
  }, 60_000);

  // All pairs take minutes, so the test reads 500 of them for each head, spread evenly
  it.each(HEADS)('%j and pairs of words', (head) => {
    const kinds = oneOfEachKind.length;
    const step = Math.floor((kinds * kinds) / 500);
    const slow: string[] = [];
    for (let at = HEADS.indexOf(head); at < kinds * kinds; at += step) {
      slow.push(...slowReaders(head, `${oneOfEachKind[Math.floor(at / kinds)]} ${oneOfEachKind[at % kinds]}`));
    }
    expect(slow).toEqual([]);
  }, 60_000);

  it.each([
    'i am not allergic to egg | but ',
    'i am not allergic to egg | am to ',
    'not allergic to egg but | but ',
    'i am not allergic to egg | but i am to egg ',
  ])('%j, found in review', (row) => {
    const [head, filling] = row.split('| ');
    expect(slowReaders(head, filling.trim())).toEqual([]);
  });
});
