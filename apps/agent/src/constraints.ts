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

const MAX_PHRASE_WORDS = 3;

/** Number of words of the longest phrase of `phrases` that starts at `words[i]`; 0 if none does. */
function phraseAt(words: string[], i: number, phrases: ReadonlySet<string>): number {
  for (let len = Math.min(MAX_PHRASE_WORDS, words.length - i); len >= 1; len--) {
    if (phrases.has(words.slice(i, i + len).join(' '))) return len;
  }
  return 0;
}

const CURRENCY_WORDS = new Set(['rs', 'inr', 'rupee', 'rupees']);

// ---------------------------------------------------------------------------
// Allergies
//
// An allergen is blocked when the user names it
//   - after a word of AVOID_NEXT:      "no peanuts", "without egg", "bina paneer"
//   - before a word of AVOID_PREVIOUS: "gluten free", and "anda mat dalna"
//   - on either side of ALLERGY_WORDS: "allergic to peanuts", "peanut allergy"
// A list goes on over commas and "and": "allergic to peanuts, dairy and soy".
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

const AVOID_NEXT = new Set(['no', 'without', 'avoid', 'exclude', 'bina']);
const AVOID_PREVIOUS = new Set(['free']);
const ALLERGY_WORDS = new Set(['allergic', 'allergy', 'allergies', 'intolerant', 'intolerance']);
const LIST_JOIN = new Set(['and', 'or', 'aur', 'ya']);
/** Words that start something new, so a list of unwanted things ends before them. */
const LIST_END = new Set(['under', 'below', 'within', 'in', 'but', 'extra', 'add', 'more', 'order', 'please']);
/** Small words between an allergen and "allergy": "peanut se allergy". */
const LIST_BEFORE_SKIP = new Set(['se', 'ka', 'ki', 'ke']);

function allergensOfWord(word: string): Allergen[] {
  return ALLERGEN_WORDS.get(word) ?? ALLERGEN_WORDS.get(word.replace(/s$/, '')) ?? [];
}

/** Reads the list that starts at `tokens[start]`: "peanuts, dairy and soy". */
function addAllergensAfter(tokens: string[], start: number, found: Set<Allergen>): void {
  // The parts between commas, up to the end of the sentence or a LIST_END word
  const parts: string[][] = [[]];
  for (let i = start; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === '.' || LIST_END.has(token)) break;
    if (token === ',') parts.push([]);
    else parts[parts.length - 1].push(token);
  }

  // Up to the first comma every allergen counts: "no dairy products", "to peanuts and soy"
  for (const word of parts[0]) {
    for (const allergen of allergensOfWord(word)) found.add(allergen);
  }

  // After a comma the list goes on only while each item is an allergen and nothing else.
  // "No onions, extra cheese" asks for cheese; it does not forbid it.
  for (const part of parts.slice(1)) {
    let item: string[] = [];
    for (const word of [...part, 'and']) {
      if (!LIST_JOIN.has(word)) {
        item.push(word);
        continue;
      }
      const allergens = item.map(allergensOfWord);
      if (item.length > 0 && allergens.every((a) => a.length > 0)) {
        for (const allergen of allergens.flat()) found.add(allergen);
      } else if (item.length > 1) {
        return;
      }
      item = [];
    }
  }
}

/** Reads the list that ends at `tokens[end]`, backwards: "peanut and soy" before "allergy". */
function addAllergensBefore(tokens: string[], end: number, found: Set<Allergen>): void {
  for (let i = end; i >= 0; i--) {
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
    if (AVOID_NEXT.has(token)) {
      addAllergensAfter(tokens, i + 1, found);
    }
    if (ALLERGY_WORDS.has(token)) {
      addAllergensAfter(tokens, i + 1, found);
      addAllergensBefore(tokens, i - 1, found);
    }
    // "anda mat dalna": do not put egg in it
    const matDalna = token === 'mat' && /^da+l/.test(tokens[i + 1] ?? '');
    if (AVOID_PREVIOUS.has(token) || matDalna) {
      addAllergensBefore(tokens, i - 1, found);
    }
  });
  return [...found];
}

// ---------------------------------------------------------------------------
// Diet
//
// A diet word about the person or the whole order sets the session's diet:
// "I am vegetarian", "veg only", "pure veg", "jain food". Any other use is a
// dish request ("add a veg biryani") and sets the diet of this turn's dishes.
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

const WHOLE_ORDER_BEFORE = new Set(['only', 'pure', 'strictly', 'sirf']);
const WHOLE_ORDER_AFTER = new Set(['only', 'food', 'khana', 'diet', 'hoon', 'hu', 'hun', 'hain']);
const PERSON_BEFORE = new Set(['im', 'main', 'hum', 'i am', 'we are', 'i eat', 'we eat', 'only eat']);
const NEGATION_WORDS = new Set(['no', 'not', 'dont', 'never']);

function isAboutPersonOrWholeOrder(tokens: string[], i: number): boolean {
  if (tokens.filter((t) => t !== ',' && t !== '.').length === 1) return true;
  if (WHOLE_ORDER_AFTER.has(tokens[i + 1]) || WHOLE_ORDER_BEFORE.has(tokens[i - 1])) return true;
  // "I am a vegetarian": look past the article
  const last = tokens[i - 1] === 'a' || tokens[i - 1] === 'an' ? i - 2 : i - 1;
  return PERSON_BEFORE.has(tokens[last]) || PERSON_BEFORE.has(`${tokens[last - 1]} ${tokens[last]}`);
}

function findDiets(tokens: string[]): Pick<TurnConstraintPatch, 'diet' | 'dish_diet'> {
  const stated = new Set<Diet>();
  let dishDiet: Diet | undefined;
  tokens.forEach((token, i) => {
    const diet = DIET_WORDS.get(token) ?? DIET_WORDS.get(token.replace(/s$/, ''));
    if (!diet) return;
    const negated = NEGATION_WORDS.has(tokens[i - 1]) || NEGATION_WORDS.has(tokens[i - 2]);
    if (diet === 'nonveg' && negated) {
      // "no non-veg", "I don't eat non-veg"
      stated.add('veg');
    } else if (!negated && isAboutPersonOrWholeOrder(tokens, i)) {
      stated.add(diet);
    } else {
      dishDiet = dishDiet ? stricterDiet(dishDiet, diet) : diet;
    }
  });

  const result: Pick<TurnConstraintPatch, 'diet' | 'dish_diet'> = {};
  // Same order as before: jain first, and "non-veg" before a plain "veg"
  const diet = (['jain', 'nonveg', 'egg', 'veg'] as const).find((d) => stated.has(d));
  if (diet) result.diet = diet;
  if (dishDiet) result.dish_diet = dishDiet;
  return result;
}

// ---------------------------------------------------------------------------
// Budget
//
// A number is a budget when a limit word stands before it ("under 300",
// "within Rs 400", "budget is 400") or after it ("500 tak", "400 ke andar").
// A number followed by a unit of time or distance is never a budget.
// ---------------------------------------------------------------------------

const LIMIT_BEFORE = new Set(['under', 'below', 'max', 'maximum', 'budget', 'within', 'upto', 'less than', 'up to', 'at most']);
const LIMIT_AFTER = new Set(['tak', 'max', 'maximum', 'ke andar', 'se kam', 'or less']);
const BETWEEN_LIMIT_AND_NUMBER = new Set(['is', 'of', 'about', 'around', 'only', 'just']);
const NOT_MONEY_UNITS = new Set(['min', 'mins', 'minute', 'minutes', 'hr', 'hrs', 'hour', 'hours', 'km', 'kms']);

function findBudget(tokens: string[]): number | undefined {
  for (let i = 0; i < tokens.length; i++) {
    if (!/^\d{2,5}$/.test(tokens[i])) continue;

    let after = i + 1;
    if (CURRENCY_WORDS.has(tokens[after])) after += 1;
    if (NOT_MONEY_UNITS.has(tokens[after])) continue;

    let before = i - 1;
    if (CURRENCY_WORDS.has(tokens[before])) before -= 1;
    while (BETWEEN_LIMIT_AND_NUMBER.has(tokens[before])) before -= 1;

    const limitBefore =
      LIMIT_BEFORE.has(tokens[before]) || LIMIT_BEFORE.has(`${tokens[before - 1]} ${tokens[before]}`);
    if (limitBefore || phraseAt(tokens, after, LIMIT_AFTER) > 0) {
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

  // Max ETA ("in 30 minutes", "within 25 mins", "under 30 min")
  const etaMatch = lower.match(/(?:in|within|under|below)\s+(\d{1,3})\s*(?:minutes?|mins?)\b/i);
  if (etaMatch?.[1]) {
    const val = Number.parseInt(etaMatch[1], 10);
    if (Number.isFinite(val) && val > 0) {
      patch.max_eta = val;
    }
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

const CONFIRM_PHRASES = new Set([
  'yes', 'yeah', 'yep', 'yup', 'ok', 'okay', 'sure',
  'confirm', 'confirmed', 'approve', 'approved', 'proceed', 'go ahead', 'do it',
  'place order', 'place the order', 'place my order', 'place it',
  'haan', 'haanji', 'theek hai', 'thik hai', 'theekhai', 'kar do', 'kardo', 'kar dijiye',
]);

const CONFIRM_FILLER = new Set([
  'please', 'pls', 'plz', 'the', 'my', 'this', 'that', 'it', 'order', 'and', 'now', 'ji',
  'thanks', 'thank you',
  // "I understand the total is over 2000 rupees": the answer to the high-value question
  'i understand', 'i know', 'total', 'is over', 'is above', 'is more than',
  ...CURRENCY_WORDS,
]);

const CANCEL_PHRASES = new Set([
  'no', 'nope', 'nah', 'cancel', 'stop', 'abort', 'nevermind', 'never mind', 'dont', 'do not',
  'nahi', 'nahin', 'nhi', 'mat', 'rehne do', 'chhodo', 'chhod do',
]);

const CANCEL_FILLER = new Set([
  'please', 'pls', 'plz', 'the', 'my', 'this', 'that', 'it', 'order', 'and', 'now', 'ji',
  'thanks', 'thank you',
  'i', 'want', 'place', 'confirm', 'do', 'kar', 'karo', 'karna', 'kardo', 'de', 'dijiye',
  'mujhe', 'chahiye', 'abhi', 'hai',
  // "theek hai nahi chahiye", "yes cancel it": the cancelling word decides
  'yes', 'ok', 'okay', 'haan', 'theek', 'thik',
]);

/** True when `message` has a phrase of `phrases` and nothing else but `filler` and rupee amounts. */
function saysOnly(message: string, phrases: ReadonlySet<string>, filler: ReadonlySet<string>): boolean {
  if (message.includes('?')) return false;
  const words = toTokens(message).filter((t) => t !== ',' && t !== '.');
  let said = false;
  for (let i = 0; i < words.length; ) {
    const phraseLength = phraseAt(words, i, phrases);
    const isRupeeAmount =
      /^\d+$/.test(words[i]) && (CURRENCY_WORDS.has(words[i - 1]) || CURRENCY_WORDS.has(words[i + 1]));
    const length = phraseLength || phraseAt(words, i, filler) || (isRupeeAmount ? 1 : 0);
    if (length === 0) return false;
    if (phraseLength > 0) said = true;
    i += length;
  }
  return said;
}

export function isExplicitConfirmation(message: string): boolean {
  return saysOnly(message, CONFIRM_PHRASES, CONFIRM_FILLER);
}

export function isExplicitCancellation(message: string): boolean {
  return saysOnly(message, CANCEL_PHRASES, CANCEL_FILLER);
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
