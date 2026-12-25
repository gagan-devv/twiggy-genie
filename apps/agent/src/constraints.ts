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

/**
 * Splits a message into lowercase words. A comma stays as "," and the end of a
 * sentence as ".", so lists and clauses can be told apart. "₹" becomes "rs",
 * "2,000" becomes "2000", "400rs" becomes "400 rs", "don't" becomes "dont",
 * "non-veg" becomes "nonveg" and "tree nuts" becomes "treenuts".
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
    .replace(/(\d)(?=\p{L})|(\p{L})(?=\d)/gu, '$1$2 ')
    .replace(/[.!?;\n]+/g, ' . ')
    .replace(/,/g, ' , ')
    .replace(/[^\p{L}\p{M}\p{N}.,\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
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
//     "nahi chahiye", "nahi khata", "mat dalna", or "nahi" at the end of a clause"
//   - after ALLERGY_WORDS or right before them: "allergic to peanuts", "peanut allergy"
// A list goes on over commas and "and": "allergic to peanuts, dairy and soy".
// A "no" that answers ("no, paneer") names nothing to avoid.
// Only a negation that belongs to the allergy word cancels it: "not allergic",
// "no allergies", "allergy nahi hai". In "dont worry im allergic to peanuts" and
// "no I am allergic to dairy" it belongs to something else. When unsure: block.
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
    CONSUME_VERBS.map((verb) => `${not} ${verb}`),
  ),
]);
const AVOID_PREVIOUS = new Set(['free']);
const ALLERGY_WORDS = new Set(['allergic', 'allergy', 'allergies', 'intolerant', 'intolerance']);
const NEGATION_WORDS = new Set(['no', 'not', 'dont', 'never', 'without', 'bina']);
const HINDI_NEGATION_WORDS = new Set(['mat', 'nahi', 'nahin', 'nhi']);
/** Words that may stand between a negation and the allergy word it belongs to: "dont have any food allergies". */
const ALLERGY_NEGATION_LINK = new Set([
  'a', 'an', 'any', 'have', 'had', 'been', 'known', 'food', 'such', 'really', 'actually', 'at', 'all', 'more',
]);
/** "no allergies except peanuts": what follows is an allergy after all. */
const EXCEPT_WORDS = new Set(['except', 'but', 'besides', 'only', 'just', 'than', 'apart']);
const LIST_JOIN = new Set(['and', 'or', 'aur', 'ya']);
/** Words that start something new, so a list of unwanted things ends before them. */
const LIST_END = new Set([
  'under', 'below', 'within', 'in', 'but', 'extra', 'add', 'more', 'order', 'please',
  // "no i want paneer", "no give me egg curry": a new request, not a list
  'i', 'we', 'give', 'get', 'want', 'need', 'show', 'make', 'bring', 'send', 'just', 'lets', 'can',
]);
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
  return !(tokens[at] === 'no' && isAdjective);
}

/** Reads the list that starts at `tokens[start]`: "peanuts, dairy and soy". */
function addAllergensAfter(tokens: string[], start: number, found: Set<Allergen>): void {
  // The parts between commas, up to the end of the sentence or a LIST_END word
  const parts: string[][] = [[]];
  let first = start;
  // "no extra cheese", "no more paneer": here the word belongs to the unwanted thing
  while (tokens[first] === 'extra' || tokens[first] === 'more') first += 1;
  for (let i = first; i < tokens.length; i++) {
    const token = tokens[i];
    // "allergic to peanuts but also dairy" goes on
    if (token === 'but' && tokens[i + 1] === 'also') continue;
    // "anything you make with egg", "dishes that have egg": still describes the unwanted thing
    const isRelative = /^(you|they|that|which)$/.test(tokens[i - 1]) && CONSUME_VERBS.includes(token);
    if (token === '.' || (LIST_END.has(token) && !isRelative)) break;
    if (token === ',') parts.push([]);
    else parts[parts.length - 1].push(token);
  }

  // Up to the first comma every allergen counts: "no dairy products", "to peanuts and soy"
  const named = parts[0].flatMap(allergensOfWord);

  // After a comma the list goes on only while each item is an allergen and nothing else.
  // "No onions, extra cheese" asks for cheese; it does not forbid it.
  list: for (const part of parts.slice(1)) {
    let item: string[] = [];
    for (const word of [...part, 'and']) {
      if (!LIST_JOIN.has(word)) {
        item.push(word);
        continue;
      }
      const allergens = item.map(allergensOfWord);
      if (item.length > 0 && allergens.every((a) => a.length > 0)) {
        named.push(...allergens.flat());
      } else if (item.length > 1) {
        break list;
      }
      item = [];
    }
  }

  for (const allergen of named) found.add(allergen);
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

function findAllergens(tokens: string[]): Allergen[] {
  const found = new Set<Allergen>();
  tokens.forEach((token, i) => {
    // "no peanuts", "can't eat peanuts"; but "no allergies" and the answer "no, paneer" name nothing
    const avoidLength = phraseAt(tokens, i, AVOID_NEXT);
    const isAnswer = token === 'no' && tokens[i + 1] === ',';
    if (avoidLength > 0 && !isAnswer && !ALLERGY_WORDS.has(tokens[i + avoidLength])) {
      addAllergensAfter(tokens, i + avoidLength, found);
    }

    // "allergic to peanuts" and "peanut allergy"; not "I am not allergic to peanuts"
    // and not "peanut se allergy nahi hai"
    if (ALLERGY_WORDS.has(token)) {
      const isDenied = deniesAllergy(tokens, i);
      if (!isDenied) {
        addAllergensAfter(tokens, i + 1, found);
        addAllergensBefore(tokens, i - 1, found);
      }
      if (isDenied || /^(only|just)$/.test(tokens[i - 1] ?? '')) {
        // "no allergies except peanuts", "not allergic to dairy, only to nuts",
        // "not only allergic to peanuts but dairy"
        for (let j = i + 1; j < tokens.length && tokens[j] !== '.'; j++) {
          if (EXCEPT_WORDS.has(tokens[j])) addAllergensAfter(tokens, j + 1, found);
        }
      }
    }

    // "gluten free"; "peanut nahi chahiye", "egg nahi khata", "anda mat dalna";
    // and "egg nahi" at the end of a clause: "egg nahi, paneer chahiye"
    const hindiAvoid =
      HINDI_NEGATION_WORDS.has(token) && /^(chahiye|kha|da+l|[,.]$|$)/.test(tokens[i + 1] ?? '');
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
// ("I am not vegetarian") sets nothing; "no non-veg" means veg.
// ---------------------------------------------------------------------------

const DIET_WORDS = new Map<string, Diet>([
  ['jain', 'jain'],
  ['veg', 'veg'],
  ['vegetarian', 'veg'],
  ['shakahari', 'veg'],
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
  'upma', 'khichdi', 'samosa', 'pakora', 'cutlet', 'puff', 'maggi', 'chaat', 'bowl', 'platter', 'combo', 'starter', 'snack',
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

function limitsWholeOrder(tokens: string[], i: number, diet: Diet): boolean {
  const isWhole = isAboutPersonOrWholeOrder(tokens, i);
  const isDish = describesDish(tokens, i);
  return diet === 'nonveg' ? isWhole && !isDish : isWhole || !isDish;
}

function findDiets(tokens: string[]): Pick<TurnConstraintPatch, 'diet' | 'dish_diet'> {
  const stated = new Set<Diet>();
  const dishDiets = new Set<Diet>();
  let dishDiet: Diet | undefined;
  tokens.forEach((token, i) => {
    const negated = isDietNegated(tokens, i);
    const diet = dietOfWord(token);
    if (!diet) {
      // "a chicken biryani" is a nonveg dish; "no egg" is not a dish
      const kind = dishKindOfWord(token);
      if (kind && !negated) dishDiets.add(kind);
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
// A number is a budget when a limit word stands before it ("under 300",
// "within Rs 400", "budget is 400") or after it ("500 tak", "400 ke andar").
// A number followed by a unit of time, distance, energy or weight is never a
// budget, also in a range ("20-30 minutes"). "within 30" may mean minutes, so
// "within" makes a budget only with a currency word or from 100 up.
// A number of minutes after a limit word is the longest delivery time.
// ---------------------------------------------------------------------------

const LIMIT_BEFORE = new Set(['under', 'below', 'max', 'maximum', 'budget', 'within', 'upto', 'less than', 'up to', 'at most']);
const LIMIT_AFTER = new Set(['tak', 'max', 'maximum', 'ke andar', 'se kam', 'or less']);
const TIME_LIMIT_BEFORE = new Set(['in', 'within', 'under', 'below', 'max', 'maximum', 'upto', 'less than', 'up to', 'at most']);
const TIME_LIMIT_AFTER = new Set(['mein', 'tak', 'max', 'ke andar', 'se kam', 'or less']);
const BETWEEN_LIMIT_AND_NUMBER = new Set(['is', 'of', 'about', 'around', 'only', 'just']);
const MINUTE_WORDS = new Set(['min', 'mins', 'minute', 'minutes']);
const NOT_MONEY_UNITS = new Set([
  ...MINUTE_WORDS, 'hr', 'hrs', 'hour', 'hours', 'km', 'kms',
  'calorie', 'calories', 'cal', 'cals', 'kcal', 'g', 'gm', 'gms', 'gram', 'grams', 'kg',
]);
const MIN_BARE_WITHIN_BUDGET = 100;

function isNumber(token: string | undefined): boolean {
  return token !== undefined && /^\d+$/.test(token);
}

/** The limit word that ends at `tokens[i]`, looking past "is", "of", "about": "budget" in "budget is 400". */
function limitWordBefore(tokens: string[], i: number, limits: ReadonlySet<string>): string | undefined {
  let at = i;
  while (BETWEEN_LIMIT_AND_NUMBER.has(tokens[at])) at -= 1;
  const two = `${tokens[at - 1]} ${tokens[at]}`;
  return limits.has(tokens[at]) ? tokens[at] : limits.has(two) ? two : undefined;
}

function findBudget(tokens: string[]): number | undefined {
  for (let i = 0; i < tokens.length; i++) {
    if (!/^\d{2,5}$/.test(tokens[i])) continue;

    // "20 minutes", and the 20 of "20-30 minutes" and "20 to 30 minutes"
    let unit = i + 1;
    if (tokens[unit] === 'to' && isNumber(tokens[unit + 1])) unit += 1;
    if (isNumber(tokens[unit])) unit += 1;
    if (NOT_MONEY_UNITS.has(tokens[i + 1]) || NOT_MONEY_UNITS.has(tokens[unit])) continue;

    const currencyAfter = CURRENCY_WORDS.has(tokens[i + 1]);
    const currencyBefore = CURRENCY_WORDS.has(tokens[i - 1]);
    const limit = limitWordBefore(tokens, currencyBefore ? i - 2 : i - 1, LIMIT_BEFORE);
    const limitAfter = phraseAt(tokens, currencyAfter ? i + 2 : i + 1, LIMIT_AFTER) > 0;
    const amount = Number.parseInt(tokens[i], 10);

    const bareWithin = limit === 'within' && !currencyBefore && !currencyAfter;
    if ((limit && !(bareWithin && amount < MIN_BARE_WITHIN_BUDGET)) || limitAfter) {
      return amount;
    }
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

export function extractTurnConstraints(message: string): TurnConstraintPatch {
  const patch: TurnConstraintPatch = {};
  const lower = message.toLowerCase();
  const tokens = toTokens(message);

  // City detection if user explicitly names one
  for (const city of CitySchema.options) {
    if (new RegExp(`\\b${city.toLowerCase()}\\b`, 'i').test(lower)) {
      patch.city = city;
      break;
    }
  }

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
// A message confirms (or cancels) only when it contains a phrase that says so
// and every other word is a harmless filler. Any other word ("but", "add",
// "later", "address", a dish name) and any question mark make it neither, so
// the model has to ask again. When unsure: not a confirmation.
// ---------------------------------------------------------------------------

/** Words that name the act of ordering. */
const ORDER_PHRASES = new Set([
  'confirm', 'confirmed', 'i confirm', 'approve', 'approved', 'proceed', 'go ahead', 'do it',
  'place order', 'place the order', 'place my order', 'place it', 'order it',
  'kar do', 'kardo', 'kar dijiye', 'karo', 'order laga do', 'order lagado', 'order laga dijiye',
]);
/** Harmless only beside an ORDER_PHRASES word: "place the order for me", "go ahead with the order". */
const ORDER_DETAIL = new Set(['for me', 'for us', 'with the order', 'with my order', 'with this order', 'with it']);
const YES_PHRASES = new Set(['yes', 'yeah', 'yep', 'yup', 'haan', 'haanji']);
/** A yes that can also just end a chat: "ok thanks". */
const WEAK_YES_PHRASES = new Set(['ok', 'okay', 'sure', 'theek hai', 'thik hai', 'theekhai']);
const THANKS_PHRASES = new Set(['thanks', 'thank you']);
const CONFIRM_FILLER = new Set([
  'please', 'pls', 'plz', 'the', 'my', 'it', 'order', 'this order', 'that order', 'and', 'now',
  'ji', 'bhai', 'yaar',
]);

// "I understand the total is over 2000 rupees": the answer to the high-value question.
// It may stand in a confirmation, but only an ORDER_PHRASES word beside it confirms.
const TOTAL_IS_OVER =
  '(?:the |my )?(?:order )?total is (?:over|above|more than) (?:(?:rs|inr) )?\\d+(?: (?:rs|inr|rupees?))?';
const TOTAL_SENTENCE = new RegExp(
  `\\b(?:(?:i understand|i know)(?: that)?(?: ${TOTAL_IS_OVER})?|${TOTAL_IS_OVER})(?= |$)`,
  'g',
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
// Not "cancel kar do, nahi chahiye", where "nahi chahiye" says the same again.
const REFUSES_TO_CANCEL = new RegExp(
  `\\b(?:dont|do not|never) (?:${CANCEL_VERBS.join('|')})\\b` +
    `|\\b(?:${CANCEL_VERBS.join('|')})(?: (?:it|the|my|order))* (?:mat|nahi|nahin|nhi|na)\\b(?! chahiye)`,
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
  if (message.includes('?')) return false;
  const text = wordsOf(message).join(' ');
  const withoutTotalSentence = text.replace(TOTAL_SENTENCE, ' ');
  const used = readPhrases(withoutTotalSentence.split(' ').filter(Boolean), {
    order: ORDER_PHRASES,
    yes: YES_PHRASES,
    weakYes: WEAK_YES_PHRASES,
    thanks: THANKS_PHRASES,
    detail: ORDER_DETAIL,
    filler: CONFIRM_FILLER,
  });
  if (!used) return false;

  const namesTheOrder = used.has('order');
  if (used.has('detail') && !namesTheOrder) return false;
  // "yes, I understand" acknowledges; it does not order
  if (withoutTotalSentence !== text && !namesTheOrder) return false;
  // "ok thanks" ends a chat; "yes thanks" and "ok confirm, thanks" answer the question
  if (used.has('thanks') && !namesTheOrder && !used.has('yes')) return false;
  return namesTheOrder || used.has('yes') || used.has('weakYes');
}

export function isExplicitCancellation(message: string): boolean {
  if (message.includes('?')) return false;
  const words = wordsOf(message);
  if (REFUSES_TO_CANCEL.test(words.join(' '))) return false;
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
