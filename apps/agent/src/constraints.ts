import {
  AllergenSchema,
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

const ALLERGEN_SYNONYMS: Array<[RegExp, Allergen]> = [
  [/\b(peanuts?|groundnuts?)\b/i, 'peanut'],
  [/\b(dairy|milk|lactose|cheese|butter|ghee|paneer)\b/i, 'dairy'],
  [/\b(shellfish|prawns?|shrimp|crab|lobster)\b/i, 'shellfish'],
  [/\b(gluten|wheat)\b/i, 'gluten'],
  [/\b(soy|soya|tofu)\b/i, 'soy'],
  [/\b(tree\s*nuts?|almonds?|cashews?|walnuts?|pistachios?)\b/i, 'tree_nut'],
  [/\b(eggs?)\b/i, 'egg'],
];

export function extractTurnConstraints(message: string): TurnConstraintPatch {
  const patch: TurnConstraintPatch = {};
  const lower = message.toLowerCase();

  // City detection if user explicitly names one
  for (const city of CitySchema.options) {
    if (new RegExp(`\\b${city.toLowerCase()}\\b`, 'i').test(lower)) {
      patch.city = city;
      break;
    }
  }

  // Diet tightening (check non-veg before standalone veg)
  if (/\bjain\b/i.test(lower)) {
    patch.diet = 'jain';
  } else if (/\bnon[-\s]?veg\b/i.test(lower)) {
    patch.diet = 'nonveg';
  } else if (/\b(vegetarian|pure veg|veg only|veg)\b/i.test(lower)) {
    patch.diet = 'veg';
  }

  // Allergen extraction ("no X", "without X", "allergic to X", "X free")
  const detectedAllergens = new Set<Allergen>();
  const negativePatterns = [
    /(?:no|without|avoid|exclude|allergic\s+to|allergy\s+to)\s+([a-z\s,]+?)(?:\.|,|under|below|in\b|within|$)/gi,
    /\b([a-z_]+)[-\s]free\b/gi,
  ];
  for (const pat of negativePatterns) {
    let m: RegExpExecArray | null;
    while ((m = pat.exec(lower)) !== null) {
      const phrase = m[1] ?? '';
      for (const [syn, allergen] of ALLERGEN_SYNONYMS) {
        if (syn.test(phrase)) {
          detectedAllergens.add(allergen);
        }
      }
    }
  }
  if (detectedAllergens.size > 0) {
    patch.allergens = [...detectedAllergens].filter((a) => AllergenSchema.safeParse(a).success);
  }

  // Max total / budget ("under 300", "below ₹350", "within 500 rs", "budget 400")
  const budgetMatch = lower.match(
    /(?:under|below|max|budget(?:\s+of)?|less\s+than|up\s+to)\s*(?:₹|rs\.?|inr)?\s*(\d{2,5})/i,
  );
  if (budgetMatch?.[1]) {
    const val = Number.parseInt(budgetMatch[1], 10);
    if (Number.isFinite(val) && val > 0) {
      patch.max_total = val;
    }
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

export function isExplicitConfirmation(message: string): boolean {
  const trimmed = message.trim().toLowerCase();
  return /^(yes|yeah|yep|confirm|confirmed|confirm order|go ahead|place(?:\s+the)?\s+order|proceed|ok|okay|sure|do it|approve|approved|haan|haan\s+ji|theek\s+hai|kar\s+do)[!.\s]*$/i.test(
    trimmed,
  ) || /\b(yes,?\s*(?:please\s*)?(?:confirm|place\s+(?:the\s+)?order|go\s+ahead)|haan\s*ji|theek\s*hai|kar\s*do)\b/i.test(trimmed);
}

export function isExplicitCancellation(message: string): boolean {
  const trimmed = message.trim().toLowerCase();
  return /^(no|nope|cancel|stop|nevermind|never mind|abort|don't order|nahi|mat\s+karo)[!.\s]*$/i.test(trimmed);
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
