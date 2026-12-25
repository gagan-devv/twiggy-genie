import {
  CitySchema,
  type Allergen,
  type City,
  type Diet,
  type UserProfile,
} from '@twiggy/shared';
import type { ConstraintState } from './types.js';

const DIET_STRICTNESS: Record<Diet, number> = {
  jain: 4,
  veg: 3,
  egg: 2,
  nonveg: 1,
};

export function stricterDiet(a: Diet, b: Diet): Diet {
  return DIET_STRICTNESS[a] >= DIET_STRICTNESS[b] ? a : b;
}

export function createInitialConstraints(profile: UserProfile): ConstraintState {
  return {
    city: profile.default_city,
    diet: profile.diet,
    allergens: [...new Set(profile.allergens)],
    max_total: profile.budget_cap ?? null,
    max_eta: null,
    min_spice: null,
    delivery_address: profile.default_address,
  };
}

export interface TurnConstraintPatch {
  city?: City;
  diet?: Diet;
  /** Diet named in a dish request ("add a veg biryani"): applies to dishes added in this turn only. */
  dish_diet?: Diet;
  allergens?: Allergen[];
  max_total?: number;
  max_eta?: number;
  min_spice?: number;
}

/** Common misspellings of words that name a limit, and other spellings of the same word. */
const SPELLINGS = new Map<string, string>([
  ...['alergic', 'allergc', 'alergc', 'allegic', 'allergick', 'allerjic', 'elergic'].map((w) => [w, 'allergic'] as const),
  ...['alergy', 'allery', 'allergi', 'alergi', 'allergey', 'elergy'].map((w) => [w, 'allergy'] as const),
  ...['alergies', 'allergys', 'alergys'].map((w) => [w, 'allergies'] as const),
  ...['penut', 'penuts', 'peanutt', 'peanus', 'peenut', 'peenuts'].map((w) => [w, 'peanut'] as const),
  ...['mungfali', 'moongfali', 'mungphali', 'mungfalli', 'moongfalli'].map((w) => [w, 'moongphali'] as const),
  ...['vegitarian', 'vegeterian', 'vegiterian', 'vegetarain'].map((w) => [w, 'vegetarian'] as const),
]);

/**
 * Splits a message into lowercase words. A comma stays as "," and the end of a
 * sentence as ".", so lists and clauses can be told apart. "₹" becomes "rs",
 * "2,000" becomes "2000", "400rs" becomes "400 rs", "don't" becomes "dont",
 * "non-veg" becomes "nonveg", "tree nuts" becomes "treenuts", "50%" becomes
 * "50 percent" and "2k" becomes "2000". Every other symbol is dropped.
 */
function toTokens(message: string): string[] {
  return message
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
    .replace(/₹/g, ' rs ')
    .replace(/\brs\./g, 'rs ')
    .replace(/&/g, ' and ')
    .replace(/non[\s-]*veg/g, 'nonveg')
    .replace(/tree[\s-]*nut/g, 'treenut')
    .replace(/\begg[\s-]+less\b(?! than)/g, 'eggless')
    .replace(/(\d)k\b/g, '$1000')
    .replace(/%/g, ' percent ')
    .replace(/(\d)(?=\p{L})|(\p{L})(?=\d)/gu, '$1$2 ')
    // "no" + line break + "peanuts" is one sentence
    .replace(/\b(no|without|avoid|exclude|allergic to|allergy to)[^\S\n]*\n\s*/g, '$1 ')
    .replace(/[.!?;\n]+/g, ' . ')
    .replace(/,/g, ' , ')
    .replace(/[^\p{L}\p{M}\p{N}.,\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => SPELLINGS.get(word) ?? word);
}

const MAX_PHRASE_WORDS = 4;

/** Number of words of the longest phrase of `phrases` that starts at `words[i]`; 0 if none does. */
function phraseAt(words: string[], i: number, phrases: ReadonlySet<string>): number {
  for (let len = Math.min(MAX_PHRASE_WORDS, words.length - i); len >= 1; len--) {
    if (phrases.has(words.slice(i, i + len).join(' '))) return len;
  }
  return 0;
}

const CURRENCY_WORDS = new Set(['rs', 'inr', 'rupee', 'rupees', 'rupaye', 'rupay', 'rupiye']);

// ---------------------------------------------------------------------------
// Allergies
//
// An allergen is blocked when the user names it
//   - after a phrase of AVOID_NEXT:    "no peanuts", "without egg", "can't eat eggs"
//   - before a word of AVOID_PREVIOUS: "gluten free", and before the Hinglish
//     "nahi chahiye", "nahi khata", "mat dalna", or "nahi" at the end of a clause
//   - before "makes me sick" or "is not allowed"
//   - after ALLERGY_WORDS or right before them: "allergic to peanuts", "peanut allergy"
// After such a word EVERY allergen up to the end of the sentence is blocked, whatever
// stands between: "allergic to many things but mainly peanuts". The only ways out:
//   - the user clears the food: "not dairy", "dairy is fine", "paneer chahiye"
//   - the user asks for it: "I want paneer", "add an egg roll" (see beginsRequest)
//   - after "no", "without", "avoid" ...: a comma, unless a plain list goes on after it
//     ("no peanuts, dairy or soy"; but "No onions, extra cheese" asks for cheese)
// A word that is in none of the lists below never clears anything. When unsure: block.
// A "no" that answers ("no, paneer") names nothing to avoid.
// Only a negation that belongs to the allergy word cancels it: "not allergic",
// "no allergies", "allergy nahi hai". In "dont worry im allergic to peanuts" and
// "no I am allergic to dairy" it belongs to something else. It clears only the foods it
// names, up to the next "but", comma or subject; the rest is read on its own (see readDenial).
// ---------------------------------------------------------------------------

const ALLERGEN_WORDS = new Map<string, Allergen[]>([
  ['peanut', ['peanut']],
  ['groundnut', ['peanut']],
  ['moongphali', ['peanut']],
  ['dairy', ['dairy']],
  ['milk', ['dairy']],
  ['lactose', ['dairy']],
  ['cheese', ['dairy']],
  ['butter', ['dairy']],
  ['ghee', ['dairy']],
  ['paneer', ['dairy']],
  ['curd', ['dairy']],
  ['dahi', ['dairy']],
  ['doodh', ['dairy']],
  ['shellfish', ['shellfish']],
  ['seafood', ['shellfish']],
  ['prawn', ['shellfish']],
  ['shrimp', ['shellfish']],
  ['crab', ['shellfish']],
  ['lobster', ['shellfish']],
  ['gluten', ['gluten']],
  ['wheat', ['gluten']],
  ['maida', ['gluten']],
  ['soy', ['soy']],
  ['soya', ['soy']],
  ['tofu', ['soy']],
  ['treenut', ['tree_nut']],
  ['almond', ['tree_nut']],
  ['cashew', ['tree_nut']],
  ['walnut', ['tree_nut']],
  ['pistachio', ['tree_nut']],
  ['kaju', ['tree_nut']],
  ['badam', ['tree_nut']],
  // "nuts" without "tree" may mean either kind: block both
  ['nut', ['tree_nut', 'peanut']],
  ['egg', ['egg']],
  ['anda', ['egg']],
  ['ande', ['egg']],
]);

const CONSUME_VERBS = ['eat', 'have', 'take', 'add', 'put', 'use', 'want', 'give', 'get', 'bring', 'send', 'make', 'include'];
const AVOID_NEXT = new Set([
  'no', 'without', 'avoid', 'exclude', 'bina',
  // "can't eat peanuts", "don't add cheese", "don't give me anything with egg"
  ...['cant', 'cannot', 'can not', 'dont', 'do not', 'never'].flatMap((not) =>
    [...CONSUME_VERBS, 'order'].map((verb) => `${not} ${verb}`),
  ),
  // "it must not contain peanuts", "I shouldn't have gluten", "my wife doesn't eat eggs"
  'not contain', 'cant contain', 'doesnt contain',
  ...['shouldnt', 'should not', 'mustnt', 'must not'].flatMap((not) =>
    [...CONSUME_VERBS, 'order', 'contain'].map((verb) => `${not} ${verb}`),
  ),
  ...['doesnt', 'does not'].flatMap((not) => ['eat', 'take', 'want'].map((verb) => `${not} ${verb}`)),
  'anything but', 'anything except', 'everything but', 'everything except', 'neither', 'zero', 'free of', 'free from',
  'nothing with', 'nothing containing', 'nothing that has', 'nothing made with',
]);
/** Requests to leave something out; "don't skip the cheese" asks for it. */
const LEAVE_OUT = new Set(['skip', 'omit', 'leave out', 'hold the']);
const AVOID_PREVIOUS = new Set(['free']);
const ALLERGY_WORDS = new Set(['allergic', 'allergy', 'allergies', 'intolerant', 'intolerance']);
const NEGATION_WORDS = new Set(['no', 'not', 'dont', 'never', 'without', 'bina']);
const HINDI_NEGATION_WORDS = new Set(['mat', 'nahi', 'nahin', 'nhi']);
/** Words that may stand between a negation and the allergy word it belongs to: "dont have any food allergies". */
const ALLERGY_NEGATION_LINK = new Set([
  'a', 'an', 'any', 'have', 'had', 'been', 'known', 'food', 'such', 'really', 'actually', 'at', 'all', 'more', 'longer',
]);
/** "no allergies except peanuts": what follows is an allergy after all. */
const EXCEPT_WORDS = new Set(['except', 'but', 'besides', 'only', 'just', 'than', 'apart']);
const LIST_JOIN = new Set(['and', 'or', 'aur', 'ya']);
const BUT_WORDS = new Set(['but', 'lekin', 'par', 'magar']);
/** Small words between an allergen and "allergy": "peanut se allergy". */
const LIST_BEFORE_SKIP = new Set(['se', 'ka', 'ki', 'ke']);

function allergensOfWord(word: string): Allergen[] {
  return ALLERGEN_WORDS.get(word) ?? ALLERGEN_WORDS.get(word.replace(/s$/, '')) ?? [];
}

/**
 * Index of the negation that belongs to `tokens[i]`, or -1. Going back from the
 * word, only words of `links` may stand between the two.
 */
function negationBefore(
  tokens: string[],
  i: number,
  negations: ReadonlySet<string>,
  links: ReadonlySet<string>,
): number {
  let j = i - 1;
  while (j >= 0 && !negations.has(tokens[j]) && links.has(tokens[j])) j -= 1;
  return j >= 0 && negations.has(tokens[j]) ? j : -1;
}

/** "not allergic", "no known allergies", "allergy nahi hai"; not "no allergic to dairy", where "no" is an answer. */
function deniesAllergy(tokens: string[], i: number): boolean {
  if (/^(nahi|nahin|nhi)$/.test(tokens[i + 1] ?? '') && /^(hai|hain|h|[,.]|)$/.test(tokens[i + 2] ?? '')) {
    return true;
  }
  const at = negationBefore(tokens, i, NEGATION_WORDS, ALLERGY_NEGATION_LINK);
  if (at < 0) return false;
  const isAdjective = tokens[i] === 'allergic' || tokens[i] === 'intolerant';
  return !(tokens[at] === 'no' && isAdjective) || tokens[at + 1] === 'longer';
}

/** Foods that are no allergen, so that "no onions extra cheese" and "I want palak paneer" can be read. */
const OTHER_FOODS = new Set([
  'onion', 'pyaaz', 'garlic', 'lehsun', 'ginger', 'tomato', 'potato', 'aloo', 'mushroom', 'capsicum', 'chilli', 'mirchi',
  'coriander', 'palak', 'matar', 'gobi', 'corn', 'sauce', 'mayo', 'chutney', 'sugar', 'salt', 'naan', 'roti', 'kulcha',
  'tandoori', 'kadai', 'kadhai', 'shahi', 'makhani', 'lassi', 'shake', 'coffee', 'chai', 'tea', 'coke',
]);
/** Words that may stand between a request and the food it asks for: "I want to have a large paneer pizza". */
const REQUEST_LINK = new Set([
  'me', 'us', 'a', 'an', 'the', 'my', 'some', 'any', 'it', 'one', 'two', 'three', 'ek', 'do', 'to', 'of', 'with', 'and', 'or', 'aur',
  'get', 'have', 'eat', 'order', 'add', 'try', 'take', 'more', 'extra', 'only', 'just', 'also', 'please',
  'plate', 'portion', 'bowl', 'glass', 'cup', 'piece', 'large', 'medium', 'small', 'big', 'hot', 'cold', 'spicy', 'fresh', 'good', 'nice',
]);
const REQUEST_VERBS = new Set(['add', 'order', 'get', 'give', 'show', 'bring', 'send', 'find', 'suggest', 'recommend']);
/** Requests that need no verb of REQUEST_VERBS. "I love cheese" is none: it does not say that cheese is fine. */
const REQUEST_PHRASES = new Set([
  ...['i', 'we'].flatMap((who) => ['want', 'need', 'would like', 'will have', 'will take'].map((verb) => `${who} ${verb}`)),
  'id like', 'ill have', 'ill take',
  'make it', 'make me', 'lets get', 'lets have', 'lets order', 'can i get', 'can i have', 'can we get', 'can we have', 'can you',
  ...['can', 'i can', 'we can'].flatMap((can) => ['eat', 'have', 'take'].map((verb) => `${can} ${verb}`)),
  'fine with', 'ok with', 'okay with',
]);
/** Only right after an answering "no": "no just paneer", "no I love paneer". */
const ANSWER_PHRASES = new Set([
  'just', ...['i', 'we'].flatMap((who) => ['like', 'love', 'prefer', 'eat'].map((verb) => `${who} ${verb}`)),
  ...['give', 'get', 'bring', 'send', 'show', 'make'].flatMap((verb) => [`${verb} me`, `${verb} us`]),
]);
/** A request may begin after these. After others the verb is no request: "no need to add cheese", "dishes you order". */
const BEFORE_REQUEST = new Set([
  ...BUT_WORDS, 'and', 'aur', 'so', 'then', 'please', 'pls', 'now', 'instead', 'hai', 'hain', 'im', 'am', 'yet', 'kindly', 'also', 'just',
  'products', 'thanks', '.',
]);
/** After a comma these begin something new: "peanut allergy, any paneer dishes?" */
const NEW_CLAUSE_WORDS = new Set([...REQUEST_VERBS, 'extra', 'want', 'need', 'which', 'any']);
const NEW_CLAUSE_PHRASES = new Set([
  'what paneer', 'what dishes', 'what do you', 'do you have', 'is there', 'are there', 'can we', 'can i', 'could you',
]);
const CLAUSE_OPENERS = new Set(['so', 'and', 'aur', 'then', 'also', 'now', 'please', 'pls', 'kindly', ...BUT_WORDS]);
/** "I want dairy removed", "add dairy to my allergies": the request is to leave the food out. */
const TAKES_REQUEST_BACK =
  /\b(?:out|removed?|excluded?|gone|avoided?|skipped|banned|nahi|nahin|nhi|mat|hata\w*|free|not|never)\b|\b(?:to|in|on|into|as) (?:(?:my|the|an?) )?(?:\w+ )?(?:allerg\w+|list)\b/;
const ALSO_WORDS = new Set(['too', 'also', 'bhi', 'either']);
const FINE = '(?:fine|ok|okay|allowed|safe|alright|no problem|not a problem|no issue|not an issue|theek hai|thik hai|chalega|chalegi)';
const IS_FINE = new RegExp(`^(?:(?:is|are) )?(?:(?:also|totally|absolutely|perfectly|completely|still|all|bhi) )?${FINE}\\b`);
const IS_WANTED =
  /^(?:(?:bhi|hi) )?(?:chahiye|dikhao|bhejo|bhej do|de do|dedo|(?:order|add) (?:karo|kar do|kardo|kar dijiye))\b/;
/** Words of a plain list after a comma: "no onions, or anything with peanuts". */
const LIST_LINK = new Set([
  'anything', 'any', 'nor', 'even', 'especially', 'mainly', 'mostly', 'products', 'product', 'items', 'stuff',
]);

/**
 * What the words before the list were. "no" may be an answer; only after an allergy or
 * "avoid" does "not X" clear X ("no peanuts not dairy" forbids both).
 */
type AvoidHead = 'no' | 'without' | 'avoid' | 'allergy';

function isDishNoun(token: string | undefined): boolean {
  return isIn(DISH_NOUNS, token) || isIn(GENERIC_DISH_NOUNS, token);
}

function isFood(token: string | undefined): boolean {
  if (token === undefined) return false;
  return allergensOfWord(token).length > 0 || isDishNoun(token) || dishKindOfWord(token) !== undefined ||
    isIn(OTHER_FOODS, token) || (token.endsWith('es') && OTHER_FOODS.has(token.slice(0, -2)));
}

/** A food the user can leave out: "onion", "pizza"; not "dishes", "items" or "fried". */
function isNamedFood(token: string): boolean {
  return isFood(token) && !isIn(GENERIC_DISH_NOUNS, token) && token !== 'fried';
}

/** The words from `tokens[from]` to the end of the clause. */
function restOfClause(tokens: string[], from: number): string[] {
  let end = from;
  while (end < tokens.length && !/^[,.]$/.test(tokens[end]) && !BUT_WORDS.has(tokens[end])) end += 1;
  return tokens.slice(from, end);
}

/** Number of words of the request that begins at `tokens[i]`, 0 if none does: "I want", "add". */
function beginsRequest(tokens: string[], i: number, start: number, head: AvoidHead): number {
  if (i === start && head === 'no') {
    // "no give me egg curry" answers; "no add cheese", "no can eat egg" and "no need for dairy" do not clearly
    if (tokens[i] === 'just' && !isNamedFood(tokens[i + 1] ?? '')) return 0;
    if (tokens[i] === 'can' && /^(eat|have|take)$/.test(tokens[i + 1])) return 0;
    return Math.max(phraseAt(tokens, i, ANSWER_PHRASES), phraseAt(tokens, i, REQUEST_PHRASES));
  }
  // "no allergies I want paneer"
  if (i === start && head === 'allergy' && tokens[i - 1] !== 'to') return phraseAt(tokens, i, REQUEST_PHRASES);
  if (!BEFORE_REQUEST.has(tokens[i - 1]) && !isFood(tokens[i - 1])) return 0;
  // The unwanted food comes first: "allergic to peanuts, so get ..." but not "allergic to just get ...";
  // or nothing is unwanted: "no please add cheese", "no allergies but I want paneer"
  const before = tokens.slice(start, i);
  const isAfterUnwanted = before.some((t) => isNamedFood(t) || t === 'hai' || t === 'hain');
  const isAfterAnswer = head === 'no' && before.every((t) => CLAUSE_OPENERS.has(t));
  const isAfterDenial = i === start && BUT_WORDS.has(tokens[i - 1]);
  if (!isAfterUnwanted && !isAfterAnswer && !isAfterDenial) return 0;
  return phraseAt(tokens, i, REQUEST_PHRASES) || (REQUEST_VERBS.has(tokens[i]) ? 1 : 0);
}

/** After a comma: "order biryani", "do you have paneer dishes", "2 egg rolls", "paneer tikka please". */
function isNewRequestClause(tokens: string[], from: number): boolean {
  let first = from;
  while (CLAUSE_OPENERS.has(tokens[first])) first += 1;
  const clause = restOfClause(tokens, first);
  if (/^(?:i|we) (?:want|need) you\b/.test(clause.join(' '))) return false;
  if (NEW_CLAUSE_WORDS.has(clause[0]) || phraseAt(clause, 0, REQUEST_PHRASES) > 0) return true;
  if (phraseAt(clause, 0, NEW_CLAUSE_PHRASES) > 0) return true;
  const isCounted = /^(a|an|one|two|three|ek|do|\d+)$/.test(clause[0] ?? '');
  return clause.some(isDishNoun) && (isCounted || clause.includes('please'));
}

/** Whether the request around `tokens[i]` is to leave that food out, or adds it to the unwanted things. */
function isRequestTakenBack(tokens: string[], i: number): boolean {
  const rest = restOfClause(tokens, i + 1);
  if (TAKES_REQUEST_BACK.test(rest.join(' '))) return true;
  return rest.some((t) => ALSO_WORDS.has(t)) && !rest.some(isDishNoun);
}

/** Whether the user says that the allergen at `tokens[i]` is no problem, or asks for it. */
function isCleared(tokens: string[], i: number, start: number, head: AvoidHead): boolean {
  // "allergic to peanuts, not dairy"; not "not only dairy"
  if (head === 'allergy' || head === 'avoid') {
    let j = i - 1;
    while (j > start && tokens[j] === 'or' && allergensOfWord(tokens[j - 1]).length > 0) j -= 2;
    while (/^(to|the|any|a)$/.test(tokens[j] ?? '')) j -= 1;
    if (j >= start && tokens[j] === 'not') return true;
  }

  // "no onions extra cheese", "no onions but with cheese"; not "no extra cheese", "no pizza with extra cheese"
  if (head !== 'allergy' && tokens.slice(start, i - 1).some(isNamedFood)) {
    const before = tokens[i - 2];
    if (tokens[i - 1] === 'extra' && (isFood(before) || /^(and|aur|but|please)$/.test(before))) return true;
    if (tokens[i - 1] === 'with' && BUT_WORDS.has(before)) return true;
  }

  // "but dairy is fine", "but dairy and soy are fine", "allergy hai, paneer chahiye".
  // Something must part this food from the unwanted ones: "no paneer chahiye" forbids it.
  let first = i;
  while (first > 0 && !/^[,.]$/.test(tokens[first - 1]) && !BUT_WORDS.has(tokens[first - 1])) first -= 1;
  const isApart = first >= start && first > 0;
  const isAfterBut = isApart && BUT_WORDS.has(tokens[first - 1]);
  const isAfterLink = head === 'allergy' && i - 1 >= start && /^(and|aur|hai|hain|so)$/.test(tokens[i - 1]);
  if (!isApart && !isAfterLink) return false;
  // "is dairy ok" asks
  if (/^(is|are)$/.test(tokens[first])) return false;
  let next = i + 1;
  while (isDishNoun(tokens[next]) || /^products?$/.test(tokens[next] ?? '') ||
    (isAfterBut && (LIST_JOIN.has(tokens[next]) || allergensOfWord(tokens[next] ?? '').length > 0))) {
    next += 1;
  }
  const rest = restOfClause(tokens, next).join(' ');
  return IS_FINE.test(rest) || IS_WANTED.test(rest);
}

/** The items after the first comma of "no onions, garlic or peanuts": only while each is an allergen or one other word. */
function addPlainList(tokens: string[], start: number, found: Set<Allergen>): void {
  let item: string[] = [];
  for (let i = start; i <= tokens.length; i++) {
    const token = tokens[i] ?? '.';
    if (token !== '.' && token !== ',' && !LIST_JOIN.has(token)) {
      item.push(token);
      continue;
    }
    // "anything with egg"; a bare "with cheese" asks for it
    const words = item.filter((t, at) => !LIST_LINK.has(t) && !(t === 'with' && item[at - 1] === 'anything'));
    const allergens = words.map(allergensOfWord);
    if (words.length > 0 && allergens.every((a) => a.length > 0)) {
      for (const allergen of allergens.flat()) found.add(allergen);
    } else if (words.length > 1) {
      return;
    }
    item = [];
    if (token === '.') return;
  }
}

/** Blocks every allergen from `tokens[start]` to the end of the sentence that the user does not clear or ask for. */
function addAllergensAfter(tokens: string[], start: number, head: AvoidHead, found: Set<Allergen>): void {
  // The next allergy word has a list of its own, also when it denies: "peanuts, dairy se allergy nahi hai"
  let end = start;
  while (end < tokens.length && tokens[end] !== '.' && !ALLERGY_WORDS.has(tokens[end])) end += 1;
  if (/^(nahi|nahin|nhi)$/.test(tokens[end + 1] ?? '') && deniesAllergy(tokens, end)) {
    while (end > start && LIST_BEFORE_SKIP.has(tokens[end - 1])) end -= 1;
    if (end > start && allergensOfWord(tokens[end - 1]).length > 0) end -= 1;
  }

  // While a request runs, the foods in it are wanted. One that began after a comma may
  // hold any words; any other ends at the first word that is not part of its order.
  let request: 'none' | 'order' | 'clause' = 'none';
  for (let i = start; i < end; i++) {
    const token = tokens[i];
    if (token === ',') {
      if (head !== 'allergy') {
        if (request === 'none') addPlainList(tokens.slice(0, end), i + 1, found);
        return;
      }
      const clause = restOfClause(tokens, i + 1);
      const goesOn: boolean = request !== 'none' && clause.some(isDishNoun) && !clause.some((t) => ALSO_WORDS.has(t));
      request = goesOn || isNewRequestClause(tokens, i + 1) ? 'clause' : 'none';
      continue;
    }
    // "no onions in the paneer tikka", "no egg under 300": what follows is not left out
    if (head !== 'allergy' && /^(under|below|within)$/.test(token)) return;
    if (head !== 'allergy' && token === 'in' && i > start && !/^(anything|things|food|cooked|fried|made)$/.test(tokens[i - 1])) return;

    if (BUT_WORDS.has(token)) request = 'none';
    const requestLength = request === 'none' ? beginsRequest(tokens, i, start, head) : 0;
    if (requestLength > 0) {
      request = 'order';
      i += requestLength - 1;
      continue;
    }
    const allergens = allergensOfWord(token);
    if (allergens.length === 0) {
      if (request === 'order' && !isIn(REQUEST_LINK, token) && !isNumber(token) && !isFood(token)) request = 'none';
      continue;
    }
    const isAskedFor = request !== 'none' && !isRequestTakenBack(tokens, i);
    if (isAskedFor || isCleared(tokens, i, start, head)) continue;
    for (const allergen of allergens) found.add(allergen);
  }
}

/**
 * Reads the list that ends at `tokens[end]`, backwards: "peanut and soy" before "allergy".
 * The list must stand right there: in "order paneer, allergic to egg" nothing does.
 */
function addAllergensBefore(tokens: string[], end: number, found: Set<Allergen>): void {
  let last = end;
  while (LIST_BEFORE_SKIP.has(tokens[last])) last -= 1;
  if (last < 0 || allergensOfWord(tokens[last]).length === 0) return;

  for (let i = last; i >= 0; i--) {
    const token = tokens[i];
    const allergens = allergensOfWord(token);
    if (allergens.length > 0) {
      for (const allergen of allergens) found.add(allergen);
    } else if (token !== ',' && !LIST_JOIN.has(token) && !LIST_BEFORE_SKIP.has(token)) {
      return;
    }
  }
}

const BAD_REACTION = new RegExp(
  '^(?:' +
    '(?:(?:always|really|usually|also|both|all|just) )?(?:makes?|made|gives?|gave) (?:me|us) (?:\\w+ ){0,2}' +
    '(?:sick|ill|unwell|itch|itchy|itching|rash|rashes|hives|vomit|swell|nauseous|allergic|reaction)\\b' +
    '|(?:is|are) (?:not|never|strictly not) (?:allowed|permitted|ok|okay|fine|acceptable|safe)\\b' +
    '|(?:isnt|arent|not|never) (?:allowed|permitted|ok|okay|acceptable|safe)\\b' +
    '|(?:do not|dont|does not|doesnt|never) (?:suit|agree with) (?:me|us)\\b' +
    '|(?:is |are )?(?:banned|forbidden)\\b|allowed (?:nahi|nahin|nhi)\\b)',
);

/** Whether "makes me sick" or "is not allowed" begins at `tokens[i]`. */
function hasBadReactionAt(tokens: string[], i: number): boolean {
  return BAD_REACTION.test(tokens.slice(i, i + 7).join(' '));
}

const PERSON =
  '(?:i|we|he|she|they|wife|husband|son|daughter|kids?|child|children|baby|mother|father|mom|mum|dad|parents|brother|sister|friends?|partner|family)';
/** "but my wife is", "but Rahul is": an allergy to the foods just denied. "my wife is not" is none. */
const SAME_ALLERGY = new RegExp(
  `(?:\\b${PERSON}|^but(?: (?!it|that|this|what|there)\\w+){1,3}) (?:am|is|are|does|do|has|have)(?: (?:too|though|actually|very|really|severely))*(?: [,.]|$)` +
    `|\\bim(?: [,.]|$)|\\b${PERSON} (?:\\w+ )?(?:cant|cannot|can not|dont|doesnt|does not|avoids?|never)\\b.*\\b(?:them|it|those|that)\\b`,
);
/** "I am to cashews", "my son is to egg". */
const IS_ALLERGIC_TO = new Set(['am to', 'im to', 'is to', 'are to']);

/**
 * Reads what follows a denied allergy at `tokens[i]`. The denial holds for the foods it
 * names, up to the next "but", comma or subject: "not allergic to dairy but I am to egg".
 */
function readDenial(tokens: string[], i: number, found: Set<Allergen>): void {
  let end = i + 1;
  while (end < tokens.length && !/^(?:[,.]|but|lekin|par|magar|i|im|we|he|she|they|my|our|his|her)$/.test(tokens[end])) end += 1;

  // A new subject without a comma goes on like "but": every allergen after it counts
  if (end < tokens.length && !/^[,.]$/.test(tokens[end]) && !BUT_WORDS.has(tokens[end])) {
    addAllergensAfter(tokens, end, 'allergy', found);
  }
  for (let j = i + 1; j < tokens.length && tokens[j] !== '.'; j++) {
    if (EXCEPT_WORDS.has(tokens[j]) || BUT_WORDS.has(tokens[j])) addAllergensAfter(tokens, j + 1, 'allergy', found);
    if (phraseAt(tokens, j, IS_ALLERGIC_TO) === 2) addAllergensAfter(tokens, j + 2, 'allergy', found);
  }

  // "but my wife is", "but my wife is allergic": to the same foods
  const rest = tokens.slice(end);
  const next = rest.findIndex((t) => ALLERGY_WORDS.has(t));
  const isNamedAgain =
    next >= 0 && !deniesAllergy(tokens, end + next) && !/^(?:to|se)$/.test(rest[next + 1] ?? '') &&
    allergensOfWord(rest[next - 1] ?? '').length === 0 && !LIST_BEFORE_SKIP.has(rest[next - 1] ?? '');
  if (isNamedAgain || SAME_ALLERGY.test(rest.join(' '))) {
    for (const allergen of tokens.slice(i + 1, end).flatMap(allergensOfWord)) found.add(allergen);
    addAllergensBefore(tokens, i - 1, found);
  }
}

function findAllergens(tokens: string[]): Allergen[] {
  const found = new Set<Allergen>();
  tokens.forEach((token, i) => {
    // "no peanuts", "can't eat peanuts"; but "no allergies" and the answer "no, paneer" name nothing
    const avoidLength = phraseAt(tokens, i, AVOID_NEXT);
    const isAnswer = token === 'no' && tokens[i + 1] === ',';
    const isIdiom = /^dont (?:get me wrong|have (?:much |any )?time)\b|^(?:free of|zero) (?:cost|charges?|delivery|fees?)\b/.test(
      tokens.slice(i, i + 4).join(' '),
    );
    if (avoidLength > 0 && !isAnswer && !isIdiom) {
      const head = token === 'no' ? 'no' : token === 'avoid' || token === 'exclude' ? 'avoid' : 'without';
      addAllergensAfter(tokens, i + avoidLength, head, found);
    }

    // "peanuts make me sick", "peanuts are not allowed"
    if (hasBadReactionAt(tokens, i)) {
      let last = i - 1;
      while (isDishNoun(tokens[last]) || /^products?$/.test(tokens[last] ?? '')) last -= 1;
      addAllergensBefore(tokens, last, found);
    }

    if (!DIET_NEGATIONS.has(tokens[i - 1])) {
      // "skip the peanuts", "leave out the nuts"
      const leaveOutLength = phraseAt(tokens, i, LEAVE_OUT);
      if (leaveOutLength > 0) addAllergensAfter(tokens, i + leaveOutLength, 'avoid', found);

      // "keep the peanuts out", "leave cheese out"
      if (token === 'keep' || token === 'leave') {
        const clause = tokens.slice(i + 1, i + 8);
        const end = clause.findIndex((t) => t === 'out' || t === ',' || t === '.');
        if (clause[end] === 'out') addAllergensAfter([...clause.slice(0, end), '.'], 0, 'without', found);
      }
    }

    // "fine with peanuts but not cashews"; "allergic to peanuts but not dairy" says the opposite
    if (token === 'but' && tokens[i + 1] === 'not') {
      const sentence = tokens.slice(tokens.lastIndexOf('.', i) + 1, i);
      const isCleared = sentence.some((t) => ALLERGY_WORDS.has(t) || t === 'avoid' || t === 'exclude' || LEAVE_OUT.has(t));
      if (!isCleared) addAllergensAfter(tokens, i + 2, 'without', found);
    }

    if (token === 'eggless' && !isDietNegated(tokens, i)) found.add('egg');
    if (token === 'vegan' && !isDietNegated(tokens, i)) found.add('dairy');

    // "allergic to peanuts" and "peanut allergy"; not "I am not allergic to peanuts"
    // and not "peanut se allergy nahi hai"
    if (ALLERGY_WORDS.has(token)) {
      const isDenied = deniesAllergy(tokens, i);
      if (!isDenied) {
        addAllergensAfter(tokens, i + 1, 'allergy', found);
        addAllergensBefore(tokens, i - 1, found);
      }
      // "no allergies except peanuts", "not allergic to dairy, only to nuts",
      // "not only allergic to peanuts but dairy"
      if (isDenied) readDenial(tokens, i, found);
    }

    // "gluten free"; "peanut nahi chahiye", "egg nahi khata", "anda mat dalna";
    // and "egg nahi" at the end of a clause: "egg nahi, paneer chahiye"
    const hindiAvoid =
      HINDI_NEGATION_WORDS.has(token) && /^(chahiye|kha|da+l|den|dein|dij|de$|do$|[,.]$|$)/.test(tokens[i + 1] ?? '');
    if (AVOID_PREVIOUS.has(token) || hindiAvoid) {
      addAllergensBefore(tokens, i - 1, found);
    }
  });
  return [...found];
}

// ---------------------------------------------------------------------------
// Diet
//
// A diet word sets the session's diet, unless it clearly describes a dish that is
// asked for: it stands right before a word of DISH_NOUNS ("add a veg biryani",
// "show me veg places") and nothing says that it is about a person or the whole
// order ("my family is veg", "only veg pizza", "all veg dishes"). When unsure: the
// session. "Non-veg" is the exception: it loosens, so when unsure it is a dish.
// A dish diet holds for this turn's dishes, unless the message names dishes of
// different diets ("one veg and one non-veg biryani"). A negated diet word
// ("I am not vegetarian") sets nothing. Any negating or avoiding word before
// "non-veg" or "meat" means veg: "I quit non-veg", "not interested in non-veg".
// ---------------------------------------------------------------------------

const DIET_WORDS = new Map<string, Diet>([
  ['jain', 'jain'],
  ['veg', 'veg'],
  ['vegetarian', 'veg'],
  ['shakahari', 'veg'],
  // Dairy is blocked with the allergens
  ['vegan', 'veg'],
  ['eggetarian', 'egg'],
  ['eggitarian', 'egg'],
  ['nonveg', 'nonveg'],
  ['nonvegetarian', 'nonveg'],
]);
/** Words for a dish that is not vegetarian, though the message has no diet word for it. */
const DISH_WORDS = new Map<string, Diet>([
  ['chicken', 'nonveg'],
  ['mutton', 'nonveg'],
  ['lamb', 'nonveg'],
  ['fish', 'nonveg'],
  ['prawn', 'nonveg'],
  ['meat', 'nonveg'],
  ['keema', 'nonveg'],
  ['seafood', 'nonveg'],
  ['egg', 'egg'],
  ['anda', 'egg'],
  ['omelette', 'egg'],
]);

/** Any of these before the diet word, in the same clause, makes it a rule and not one dish. */
const WHOLE_ORDER_BEFORE = new Set([
  'only', 'pure', 'strictly', 'sirf', 'always', 'usually', 'mostly', 'keep', 'prefer', 'follow', 'eats',
  'everything', 'everyone', 'everybody', 'all', 'whole', 'entire', 'family', 'sab', 'sabhi',
]);
const WHOLE_ORDER_AFTER = new Set([
  'only', 'please', 'food', 'khana', 'diet', 'meal', 'meals', 'breakfast', 'brunch', 'lunch', 'dinner',
  'hoon', 'hu', 'hun', 'hain',
]);
const PERSON_BEFORE = new Set([
  'im', 'am', 'is', 'are', 'was', 'be', 'been', 'become', 'became', 'turned', 'gone', 'went',
  'main', 'hum', 'i eat', 'we eat',
]);
/** Words between a person and the diet word: "I am now a strict vegetarian". */
const BEFORE_DIET_SKIP = new Set(['a', 'an', 'now', 'also', 'strict', 'very', 'both', 'mostly', 'actually', 'really']);

const DISH_NOUNS = new Set([
  'biryani', 'pulao', 'rice', 'thali', 'pizza', 'burger', 'sandwich', 'wrap', 'roll', 'kathi', 'frankie', 'pasta',
  'noodle', 'noodles', 'hakka', 'chowmein', 'manchurian', 'momo', 'momos', 'soup', 'salad', 'curry', 'korma', 'kurma',
  'kolhapuri', 'kofta', 'kebab', 'kabab', 'tikka', 'masala', 'gravy', 'dum', 'fried', 'paratha', 'dosa', 'idli', 'uttapam',
  'vada', 'pav', 'sambar', 'bhaji', 'chole', 'dal', 'cake', 'upma', 'khichdi', 'samosa', 'pakora', 'cutlet', 'puff', 'maggi', 'chaat', 'bowl', 'platter', 'combo', 'starter', 'snack',
]);
/** Dish words that may also mean the whole order: "veg dishes for everyone". */
const GENERIC_DISH_NOUNS = new Set(['dish', 'dishes', 'item', 'option', 'place', 'restaurant']);
const GROUP_WORDS = new Set(['everyone', 'everybody', 'all', 'us', 'family', 'sab', 'sabhi']);
/** Between two diet words of one choice: "one veg and one non-veg biryani". */
const CHOICE_SKIP = new Set([...LIST_JOIN, 'a', 'an', 'one', 'two', 'three', 'ek', 'do']);

/** A negation belongs to a diet word over these: "I am not really a strict vegetarian", "don't give me non-veg". */
const DIET_NEGATIONS = new Set([...NEGATION_WORDS, 'cant', 'cannot', 'isnt', 'arent']);
const DIET_NEGATION_LINK = new Set([
  ...CONSUME_VERBS, 'a', 'an', 'the', 'any', 'all', 'only', 'pure', 'strict', 'strictly', 'really', 'even', 'also', 'both',
  'longer', 'more', 'like', 'need', 'me', 'us',
]);

function isIn(words: ReadonlySet<string>, token: string | undefined): boolean {
  return token !== undefined && (words.has(token) || words.has(token.replace(/s$/, '')));
}

function dietOfWord(token: string): Diet | undefined {
  return DIET_WORDS.get(token) ?? DIET_WORDS.get(token.replace(/s$/, ''));
}

function dishKindOfWord(token: string): Diet | undefined {
  return dietOfWord(token) ?? DISH_WORDS.get(token) ?? DISH_WORDS.get(token.replace(/s$/, ''));
}

function isDietNegated(tokens: string[], i: number): boolean {
  if (HINDI_NEGATION_WORDS.has(tokens[i + 1])) return true;
  const at = negationBefore(tokens, i, DIET_NEGATIONS, DIET_NEGATION_LINK);
  // "no only veg please": the "no" is an answer
  return at >= 0 && !(tokens[at] === 'no' && /^(only|strictly)$/.test(tokens[at + 1]));
}

const REFUSING_WORDS = new Set([
  ...DIET_NEGATIONS, 'nothing', 'nobody', 'none', 'neither', 'nor', 'zero', 'minus', 'against', 'away', 'except',
  'avoid', 'avoids', 'avoiding', 'avoided', 'exclude', 'excluding', 'skip', 'skipping', 'omit', 'quit', 'quitting', 'stop', 'stopped',
  'left', 'refuse', 'refrain', 'hate', 'hates', 'dislike', 'dislikes', 'ban', 'banned',
  'doesnt', 'didnt', 'wont', 'wouldnt', 'shouldnt', 'couldnt', 'mustnt', 'wasnt',
]);

/** Whether "non-veg" or "meat" at `tokens[i]` is refused: a REFUSING_WORDS word in its clause, or "nahi" after it. */
function isNonvegRefused(tokens: string[], i: number): boolean {
  if (isDietNegated(tokens, i)) return true;
  let next = i + 1;
  while (/^(food|khana|dish|dishes|items?|products?|bhi|is|are|ka|ki|bilkul|kabhi)$/.test(tokens[next] ?? '')) next += 1;
  const after = tokens.slice(next, next + 2).join(' ');
  if (/^(nahi|nahin|nhi|mat|free|chhod\w*|band|banned)\b|^(not|never) (allowed|ok|okay|fine|permitted|for)$/.test(after)) return true;

  const isDish = isDishNoun(tokens[i + 1]);
  let join: string | undefined;
  for (let j = i - 1; j >= 0 && tokens[j] !== '.'; j--) {
    const token = tokens[j];
    if (LIST_JOIN.has(token) || token === ',') {
      // "no egg, meat" is a list; "no, nonveg" and "no onions, nonveg biryani" are not
      if (token === ',' && (isDish || !isFood(tokens[j - 1]))) return false;
      join = token;
      continue;
    }
    if (BUT_WORDS.has(token)) return false;
    const diet = dietOfWord(token);
    if (diet !== undefined && diet !== 'nonveg') return false;
    // "no onion nonveg biryani", "no onion and a nonveg biryani" ask for the dish
    if (isFood(token) && (join === undefined || (isDish && join !== 'or' && join !== 'ya'))) return false;
    if (token === 'up' && /^(gave|give|given|giving)$/.test(tokens[j - 1] ?? '')) return true;
    if (!REFUSING_WORDS.has(token)) continue;
    const following = tokens[j + 1];
    // "I don't mind non-veg", "no problem with non-veg", "why not non-veg", "not too spicy non-veg"
    if (/^(mind|problem|problems|issue|issues|objection|only|strictly|too|very|so|more|less|you)$/.test(following)) return false;
    if (tokens[j - 1] === 'why') return false;
    // "no I want non-veg"
    return !(token === 'no' && phraseAt(tokens, j + 1, REQUEST_PHRASES) + phraseAt(tokens, j + 1, ANSWER_PHRASES) > 0);
  }
  return false;
}

function isAboutPersonOrWholeOrder(tokens: string[], i: number): boolean {
  if (tokens.filter((t) => t !== ',' && t !== '.').length === 1) return true;
  if (WHOLE_ORDER_AFTER.has(tokens[i + 1])) return true;
  for (let j = i - 1; j >= 0 && tokens[j] !== ',' && tokens[j] !== '.'; j--) {
    if (WHOLE_ORDER_BEFORE.has(tokens[j])) return true;
  }
  let last = i - 1;
  while (BEFORE_DIET_SKIP.has(tokens[last])) last -= 1;
  return PERSON_BEFORE.has(tokens[last]) || PERSON_BEFORE.has(`${tokens[last - 1]} ${tokens[last]}`);
}

/** "veg biryani", "veg places", and the "veg" of "one veg and one chicken biryani". */
function describesDish(tokens: string[], i: number): boolean {
  const next = tokens[i + 1];
  const isGeneric = isIn(GENERIC_DISH_NOUNS, next);
  if (isGeneric || isIn(DISH_NOUNS, next)) {
    // "veg dishes only", "veg options for everyone" are about the whole order
    for (let j = i + 2; j < tokens.length && tokens[j] !== ',' && tokens[j] !== '.'; j++) {
      if (/^(only|sirf|always)$/.test(tokens[j]) || (isGeneric && GROUP_WORDS.has(tokens[j]))) return false;
    }
    return true;
  }

  // Two kinds side by side are a choice, not a limit, when the other kind is less strict.
  // "veg, nonveg" and "jain and veg" are one only when counted: "one veg, one nonveg biryani"
  const isCounted = /^(a|an|one|two|three|ek|do|\d+)$/.test(tokens[i - 1] ?? '');
  let j = i + 1;
  while (CHOICE_SKIP.has(tokens[j]) || isNumber(tokens[j]) || (isCounted && tokens[j] === ',')) j += 1;
  const other = j > i + 1 && j < tokens.length ? dishKindOfWord(tokens[j]) : undefined;
  const own = dietOfWord(tokens[i]);
  if (other === undefined || own === undefined || (other === 'veg' && !isCounted)) return false;
  return DIET_STRICTNESS[other] < DIET_STRICTNESS[own];
}

/** "two non-veg meals and one veg meal", "half veg half non-veg": shares of one order, no limit. */
function isShareOfMixedOrder(tokens: string[], i: number): boolean {
  const isShare = (at: number) => /^(half|one|two|three|four|five|ek|do|\d+)$/.test(tokens[at - 1] ?? '');
  // "we are two veg and one non-veg" is about people
  if (!isShare(i) || tokens.some((t) => /^(am|is|are|hum|hain)$/.test(t))) return false;
  const diets = new Set(tokens.filter((_, at) => isShare(at)).map(dietOfWord));
  return diets.has('nonveg') && diets.has('veg') && dietOfWord(tokens[i]) !== 'jain';
}

function limitsWholeOrder(tokens: string[], i: number, diet: Diet): boolean {
  if (isShareOfMixedOrder(tokens, i)) return false;
  const isWhole = isAboutPersonOrWholeOrder(tokens, i);
  const isDish = describesDish(tokens, i);
  return diet === 'nonveg' ? isWhole && !isDish : isWhole || !isDish;
}

function findDiets(tokens: string[]): Pick<TurnConstraintPatch, 'diet' | 'dish_diet'> {
  const stated = new Set<Diet>();
  const dishDiets = new Set<Diet>();
  let dishDiet: Diet | undefined;
  tokens.forEach((token, i) => {
    const diet = dietOfWord(token);
    const isMeat = token === 'meat' || token === 'meats';
    const negated = diet === 'nonveg' || isMeat ? isNonvegRefused(tokens, i) : isDietNegated(tokens, i);
    if (!diet) {
      // "a chicken biryani" is a nonveg dish; "no egg" is not a dish
      const kind = dishKindOfWord(token);
      if (kind && !negated) dishDiets.add(kind);
      // "I don't eat meat", "no meat please"
      if (isMeat && negated) stated.add('veg');
    } else if (negated) {
      // "no non-veg", "I don't eat non-veg" mean veg; "I am not vegetarian" says nothing to enforce
      if (diet === 'nonveg') stated.add('veg');
    } else if (limitsWholeOrder(tokens, i, diet)) {
      stated.add(diet);
    } else {
      dishDiets.add(diet);
      dishDiet = diet;
    }
  });

  const result: Pick<TurnConstraintPatch, 'diet' | 'dish_diet'> = {};
  // Several diets for one order ("my family is veg but I am non-veg"): the strictest
  if (stated.size > 0) result.diet = [...stated].reduce(stricterDiet);
  // One diet for all dishes of the request, or none: it must not refuse a dish the user asked for
  if (dishDiet && dishDiets.size === 1) result.dish_diet = dishDiet;
  return result;
}

// ---------------------------------------------------------------------------
// Budget and delivery time
//
// A number is a budget when "budget", "under" or "below" stands before it. After
// a limit word that is also used for counts ("max 500", "within Rs 400", "not
// more than 350", "500 tak") it needs a currency word, or must be 100 or more
// with no noun behind it: "max 10 pieces" and "up to 150 guests" are counts.
// A number followed by a unit of time, distance, energy, weight or by "%" is
// never a budget, also in a range ("20-30 minutes").
// A number of minutes after a limit word is the longest delivery time.
// ---------------------------------------------------------------------------

const BUDGET_BEFORE = new Set(['under', 'below', 'budget']);
const COUNT_LIMIT_BEFORE = new Set([
  'max', 'maximum', 'within', 'upto', 'less than', 'cheaper than', 'up to', 'at most', 'not more than', 'no more than',
  'nothing over', 'nothing above', 'not over', 'not above',
]);
const LIMIT_BEFORE = new Set([...BUDGET_BEFORE, ...COUNT_LIMIT_BEFORE]);
const LIMIT_AFTER = new Set(['tak', 'max', 'maximum', 'ke andar', 'se kam', 'or less']);
/** Words after a bare number that do not make it a count: "within 400 for two", "max 500 please". */
const NOT_A_NOUN = new Set([
  ...LIST_JOIN, ',', '.', 'for', 'in', 'on', 'at', 'to', 'with', 'without', 'no', 'not', 'but', 'if', 'that', 'which', 'please', 'pls',
  'only', 'total', 'budget', 'per', 'each', 'all', 'overall', 'i', 'we', 'my', 'is', 'and', 'ka', 'ki', 'ke', 'se', 'mein', 'hai', 'ho',
  'kuch', 'tak', 'max', 'maximum', 'under', 'within', 'near', 'now', 'today', 'tonight', 'allergic', 'spicy',
]);
const TIME_LIMIT_BEFORE = new Set(['in', 'within', 'under', 'below', 'max', 'maximum', 'upto', 'less than', 'up to', 'at most', 'not more than', 'no more than']);
const TIME_LIMIT_AFTER = new Set(['mein', 'tak', 'max', 'ke andar', 'se kam', 'or less']);
const BETWEEN_LIMIT_AND_NUMBER = new Set(['is', 'of', 'about', 'around', 'only', 'just']);
const MINUTE_WORDS = new Set(['min', 'mins', 'minute', 'minutes']);
const NOT_MONEY_UNITS = new Set([
  ...MINUTE_WORDS, 'hr', 'hrs', 'hour', 'hours', 'km', 'kms',
  'metre', 'metres', 'meter', 'meters', 'percent', 'pieces', 'pcs', 'plate', 'plates',
  'people', 'person', 'persons', 'guest', 'guests', 'log', 'logon', 'members', 'friends', 'kids',
  'calorie', 'calories', 'cal', 'cals', 'kcal', 'g', 'gm', 'gms', 'gram', 'grams', 'kg',
]);
const MIN_BARE_BUDGET = 100;

function isNumber(token: string | undefined): boolean {
  return token !== undefined && /^\d+$/.test(token);
}

/** The limit word that ends at `tokens[i]`, looking past "is", "of", "about": "budget" in "budget is 400". */
function limitWordBefore(tokens: string[], i: number, limits: ReadonlySet<string>): string | undefined {
  let at = i;
  while (BETWEEN_LIMIT_AND_NUMBER.has(tokens[at])) at -= 1;
  const two = `${tokens[at - 1]} ${tokens[at]}`;
  return [tokens[at], two, `${tokens[at - 2]} ${two}`].find((phrase) => limits.has(phrase));
}

function findBudget(tokens: string[]): number | undefined {
  for (let i = 0; i < tokens.length; i++) {
    if (!/^\d{2,5}$/.test(tokens[i])) continue;

    // "20 minutes", and the 20 of "20-30 minutes" and "20 to 30 minutes"
    let unit = i + 1;
    if (tokens[unit] === 'to' && isNumber(tokens[unit + 1])) unit += 1;
    // "under 300 2 plates" is no range
    if (isNumber(tokens[unit]) && Number(tokens[unit]) > Number(tokens[i])) unit += 1;
    else unit = i + 1;
    if (NOT_MONEY_UNITS.has(tokens[i + 1]) || NOT_MONEY_UNITS.has(tokens[unit])) continue;

    const currencyAfter = CURRENCY_WORDS.has(tokens[i + 1]);
    const currencyBefore = CURRENCY_WORDS.has(tokens[i - 1]);
    const limit = limitWordBefore(tokens, currencyBefore ? i - 2 : i - 1, LIMIT_BEFORE);
    const limitAfter = phraseAt(tokens, currencyAfter ? i + 2 : i + 1, LIMIT_AFTER) > 0;
    const amount = Number.parseInt(tokens[i], 10);

    if (!limit && !limitAfter) continue;
    const hasCurrency = currencyBefore || currencyAfter;
    const next = tokens[i + 1];
    const isCount =
      amount < MIN_BARE_BUDGET ||
      (next !== undefined && !NOT_A_NOUN.has(next) && !isNumber(next) && dietOfWord(next) === undefined);
    if (hasCurrency || (limit && BUDGET_BEFORE.has(limit)) || !isCount) return amount;
  }
  return undefined;
}

function findMaxEta(tokens: string[]): number | undefined {
  for (let i = 0; i < tokens.length; i++) {
    if (!/^\d{1,3}$/.test(tokens[i]) || !MINUTE_WORDS.has(tokens[i + 1])) continue;

    // "within 20-30 minutes", "within 20 to 30 minutes": the limit word stands before the lower number
    let before = i - 1;
    if (tokens[before] === 'to' && isNumber(tokens[before - 1])) before -= 2;
    else if (isNumber(tokens[before])) before -= 1;

    if (limitWordBefore(tokens, before, TIME_LIMIT_BEFORE) || phraseAt(tokens, i + 2, TIME_LIMIT_AFTER) > 0) {
      return Number.parseInt(tokens[i], 10);
    }
  }
  return undefined;
}

/** After a city name these make it a kind of food: "Delhi style chaat", "Mumbai street food". */
const CITY_STYLE_WORDS = new Set(['style', 'styled', 'type', 'street', 'special', 'wala', 'wali', 'chicken', 'mutton', 'fish', 'paneer']);
const PLACE_BEFORE = new Set(['in', 'at', 'to', 'from', 'near', 'around', 'city']);

function findCity(tokens: string[]): City | undefined {
  return CitySchema.options.find((city) =>
    tokens.some((token, i) => {
      if (token !== city.toLowerCase()) return false;
      if (PLACE_BEFORE.has(tokens[i - 1]) && !/^(style|styled|type)$/.test(tokens[i + 1] ?? '')) return true;
      const food = /^(ka|ki|ke)$/.test(tokens[i + 1] ?? '') ? tokens[i + 2] : tokens[i + 1];
      return !CITY_STYLE_WORDS.has(food) && !isIn(DISH_NOUNS, food);
    }),
  );
}

export function extractTurnConstraints(message: string): TurnConstraintPatch {
  const patch: TurnConstraintPatch = {};
  const lower = message.toLowerCase();
  const tokens = toTokens(message);

  const city = findCity(tokens);
  if (city) patch.city = city;

  Object.assign(patch, findDiets(tokens));

  const allergens = findAllergens(tokens);
  if (allergens.length > 0) {
    patch.allergens = allergens;
  }

  const budget = findBudget(tokens);
  if (budget !== undefined && budget > 0) {
    patch.max_total = budget;
  }

  const maxEta = findMaxEta(tokens);
  if (maxEta !== undefined && maxEta > 0) {
    patch.max_eta = maxEta;
  }

  // Spice preference
  if (/\b(very\s+spicy|extra\s+spicy)\b/i.test(lower)) {
    patch.min_spice = 4;
  } else if (/\bspicy\b/i.test(lower)) {
    patch.min_spice = 3;
  }

  return patch;
}

export function mergeConstraints(
  current: ConstraintState,
  patch: TurnConstraintPatch,
  profileFloor: UserProfile,
): ConstraintState {
  const mergedAllergens = Array.from(
    new Set([...profileFloor.allergens, ...current.allergens, ...(patch.allergens ?? [])]),
  );

  // Profile diet is a floor: can tighten (e.g. nonveg -> veg) but never relax below profile
  const candidateDiet = patch.diet ?? current.diet;
  const diet = stricterDiet(profileFloor.diet, candidateDiet);

  return {
    city: patch.city ?? current.city,
    diet,
    allergens: mergedAllergens,
    max_total: patch.max_total ?? current.max_total,
    max_eta: patch.max_eta ?? current.max_eta,
    min_spice: patch.min_spice ?? current.min_spice,
    delivery_address: current.delivery_address || profileFloor.default_address,
  };
}

// ---------------------------------------------------------------------------
// Confirming and cancelling
//
// A message confirms only when the whole of it reads as "order it now": it has
// to match CONFIRMATION from the first word to the last. The raw text is looked
// at first: a character that is not in CONFIRMING_CHARACTERS (a question mark of
// any script, "👎", "❌", ":(") may turn the meaning, so it makes it neither.
// A message cancels when it contains a cancelling phrase and every other word is
// a harmless filler. When unsure: neither, so the model has to ask again.
// ---------------------------------------------------------------------------

const CONFIRMING_CHARACTERS = /^(?:[\p{L}\p{M}\p{N}\s.,!'₹-]|(?:👍|🙏)[\u{1F3FB}-\u{1F3FF}]?|[✅😊]\uFE0F?)*$/u;
const QUESTION_MARK = /[?\u037E\u061F\u203D\u2047-\u2049\u2753\u2754\uFE56\uFF1F]/;

const oneOf = (...phrases: string[]) => `(?:${phrases.join('|')})`;
const PLEASE = oneOf('please', 'pls', 'plz');
const FRIENDLY = oneOf(PLEASE, 'ji', 'bhai', 'yaar');
const THANKS = oneOf('thanks', 'thank you(?: (?:so|very) much)?');
const YES = oneOf('yes', 'yess', 'yeah', 'yep', 'yup', 'haan', 'haanji', 'hanji');
/** A yes that can also just end a chat, so beside it only "please" or "ji" may stand. */
const WEAK_YES = oneOf('ok', 'okay', 'sure', 'theek hai', 'thik hai', 'theekhai');
/** Agreement that confirms only together with an order: "looks good, place it". */
const APPROVAL = oneOf('looks good', 'sounds good', 'bilkul', 'pakka', 'ha');
const THE_ORDER = oneOf('it', '(?:(?:the|my|this|that) )?(?:high value )?order');
const KAR_DO = oneOf('kar do', 'kardo', 'kar dijiye', 'karo');
/** Tells to place the order. */
const ORDER_NOW = oneOf(
  `(?:i )?confirm(?: ${THE_ORDER})?`, `approve(?: ${THE_ORDER})?`,
  `(?:proceed|go ahead)(?: with ${THE_ORDER})?`, 'do it', `place ${THE_ORDER}`, 'order it',
  `(?:(?:(?:the|my|this) )?order )?(?:confirm )?${KAR_DO}(?: order)?`, `confirm order ${KAR_DO}`,
  'order (?:laga do|lagado|laga dijiye)',
);
// "I understand the total is over 2000 rupees": the answer to the high-value question.
// It may stand beside an order, but confirms nothing by itself.
const TOTAL_IS_OVER =
  '(?:the |my )?(?:order )?total is (?:over|above|more than) (?:(?:rs|inr) )?\\d+(?: (?:rs|inr|rupees?))?';
const I_UNDERSTAND = '(?:i understand|i know)(?: that)?';

const OPENING = oneOf(YES, WEAK_YES, APPROVAL, FRIENDLY, I_UNDERSTAND, TOTAL_IS_OVER);
const ORDER_DETAIL = oneOf('for me', 'for us', 'now', FRIENDLY);
const ORDER_PART = `${ORDER_NOW}(?: ${ORDER_DETAIL}){0,3}`;
// The repeats are bounded, so a long message cannot make the match slow.
const CONFIRMATION = new RegExp(
  `^${oneOf(
    // "yes, please confirm and place the order now, thanks"
    `(?:${OPENING} ){0,5}${ORDER_PART}(?: (?:and )?(?:${PLEASE} )?${ORDER_PART}){0,2}(?: ${I_UNDERSTAND} ${TOTAL_IS_OVER})?(?: (?:and )?${THANKS})?`,
    `(?:${oneOf(WEAK_YES, FRIENDLY)} ){0,3}${YES}(?: ${oneOf(YES, WEAK_YES, FRIENDLY)}){0,4}(?: ${THANKS})?`,
    `${WEAK_YES}(?: ${oneOf(PLEASE, 'ji')})?`,
    // "order confirmed" and "ok confirmed" may be a question or a remark
    `(?:${YES} )?${oneOf('confirmed', 'approved')}`,
    'haan place kar do', 'order place kar do',
  )}$`,
);

const CANCEL_VERBS = ['cancel', 'stop', 'abort'];
/** A wish is part of a cancellation only right after its negation: "don't place", "do not confirm". */
const WISH_VERBS = ['want', 'order', 'place', 'confirm', 'do'];
const CANCEL_PHRASES = new Set([
  'no', 'nope', 'nah', 'nahi', 'nahin', 'nhi', 'nahi chahiye', 'mat',
  ...CANCEL_VERBS, 'nevermind', 'never mind', 'rehne do', 'chhodo', 'chhod do',
  'dont', 'do not',
  ...['dont', 'do not'].flatMap((not) => WISH_VERBS.map((wish) => `${not} ${wish}`)),
  'confirm mat', 'confirm nahi', 'place mat',
]);
const CANCEL_FILLER = new Set([
  'please', 'pls', 'plz', 'the', 'my', 'it', 'order', 'this order', 'that order', 'and', 'now',
  'ji', 'bhai', 'yaar', 'thanks', 'thank you',
  'i', 'mujhe', 'abhi', 'kar do', 'kardo', 'kar dijiye', 'karo', 'karna',
  // "theek hai nahi chahiye", "yes cancel it": the cancelling word decides
  'yes', 'ok', 'okay', 'haan', 'theek hai', 'thik hai',
]);
// Refusing to cancel: "don't cancel", "do not stop", "cancel mat karo", "order cancel nahi karna".
// Not "cancel kar do, nahi chahiye", where "nahi chahiye" says the same again. "mat cancel
// karo" refuses too; "nahi, cancel kar do" cancels, as its "nahi" is an answer.
const REFUSES_TO_CANCEL = new RegExp(
  `\\b(?:dont|do not|never) (?:${CANCEL_VERBS.join('|')})\\b` +
    `|\\b(?:${CANCEL_VERBS.join('|')})(?: (?:it|the|my|order))* (?:mat|nahi|nahin|nhi|na)\\b(?! chahiye)` +
    `|\\bmat (?:(?:it|the|my|order) )*(?:${CANCEL_VERBS.join('|')})\\b`,
);
/** "no, order kar do": a "no" before an order may answer another question, so it cancels nothing. */
const ANSWERS_THEN_ORDERS = new RegExp(
  '^(?:(?:yes|ok|okay|haan|please|ji|bhai|yaar) )*(?:(?:no|nope|nah|nahi|nahin|nhi)\\b ?)+' +
    `(?!.*\\b(?:${CANCEL_VERBS.join('|')}|no|nahi|nahin|nhi|mat|dont|not|rehne|chhodo|chhod)\\b)` +
    '.*\\b(?:kar do|kardo|kar dijiye|karo)\\b',
);

function wordsOf(message: string): string[] {
  return toTokens(message).filter((t) => t !== ',' && t !== '.');
}

/**
 * Reads `words` as a row of phrases from `lists`, the longest first.
 * Returns the names of the lists that were used, or null when a word is in none of them.
 */
function readPhrases(words: string[], lists: Record<string, ReadonlySet<string>>): Set<string> | null {
  const used = new Set<string>();
  for (let i = 0; i < words.length; ) {
    let longest = 0;
    let name = '';
    for (const [listName, phrases] of Object.entries(lists)) {
      const length = phraseAt(words, i, phrases);
      if (length > longest) {
        longest = length;
        name = listName;
      }
    }
    if (longest === 0) return null;
    used.add(name);
    i += longest;
  }
  return used;
}

export function isExplicitConfirmation(message: string): boolean {
  return CONFIRMING_CHARACTERS.test(message) && CONFIRMATION.test(wordsOf(message).join(' '));
}

export function isExplicitCancellation(message: string): boolean {
  if (QUESTION_MARK.test(message)) return false;
  const words = wordsOf(message);
  const text = words.join(' ');
  if (REFUSES_TO_CANCEL.test(text) || ANSWERS_THEN_ORDERS.test(text)) return false;
  const used = readPhrases(words, { cancel: CANCEL_PHRASES, filler: CANCEL_FILLER });
  return used !== null && used.has('cancel');
}

export function isUnderspecifiedRequest(message: string): boolean {
  const lower = message.trim().toLowerCase();
  return /^(something\s+nice|anything|surprise\s+me|what\s+should\s+i\s+eat|food|hungry|help|hi|hello)[!?.]*$/i.test(
    lower,
  );
}

export function isAmbiguousEditRequest(message: string): boolean {
  const lower = message.trim().toLowerCase();
  return /^(make\s+it\s+\w+|double\s+it|add\s+another(?:\s+one)?|same\s+again|one\s+more|remove\s+it|swap\s+it)[!?.]*$/i.test(
    lower,
  );
}
