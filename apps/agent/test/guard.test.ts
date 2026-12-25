import { describe, expect, it } from 'vitest';
import type { Allergen, CartItemView, CartView, Diet, Dish, OrderPreview, UserProfile } from '@twiggy/shared';
import {
  createInitialConstraints,
  extractTurnConstraints,
  isExplicitCancellation,
  isExplicitConfirmation,
  mergeConstraints,
} from '../src/constraints.js';
import { SessionStore } from '../src/session-store.js';
import { validateAndGuardToolCall } from '../src/tool-guard.js';

const NONVEG_PROFILE: UserProfile = {
  user_id: '11111111-1111-4111-8111-111111111111',
  email: 'user@example.com',
  name: 'Aarav',
  diet: 'nonveg',
  allergens: [],
  default_city: 'Bengaluru',
  default_address: '100 Feet Road, Indiranagar, Bengaluru',
  default_lat: 12.97,
  default_lng: 77.64,
  budget_cap: null,
};

type Reading = 'confirm' | 'cancel' | 'neither';

// What a message means while a preview is waiting for the user's answer.
const CONFIRMATION_EXAMPLES: Array<[string, Reading]> = [
  // Worked before and must keep working
  ['yes', 'confirm'],
  ['Yes', 'confirm'],
  ['YES!', 'confirm'],
  ['yeah', 'confirm'],
  ['yep.', 'confirm'],
  ['confirm', 'confirm'],
  ['Confirmed', 'confirm'],
  ['confirm order', 'confirm'],
  ['go ahead', 'confirm'],
  ['place order', 'confirm'],
  ['place the order', 'confirm'],
  ['proceed', 'confirm'],
  ['ok', 'confirm'],
  ['Okay!', 'confirm'],
  ['sure', 'confirm'],
  ['do it', 'confirm'],
  ['approve', 'confirm'],
  ['approved', 'confirm'],
  ['haan', 'confirm'],
  ['haan ji', 'confirm'],
  ['Haanji', 'confirm'],
  ['theek hai', 'confirm'],
  ['Theek hai!', 'confirm'],
  ['kar do', 'confirm'],
  ['kardo', 'confirm'],
  ['Yes, confirm', 'confirm'],
  ['yes,confirm', 'confirm'],
  ['yes please confirm', 'confirm'],
  ['Yes, go ahead', 'confirm'],
  ['yes place the order', 'confirm'],
  ['Yes, confirm and place the order', 'confirm'],
  ['Yes, please confirm and place the order now.', 'confirm'],
  ['Yes, I understand the total is over 2000 rupees. Please confirm and place the order.', 'confirm'],
  ['Yes, I understand the total is over ₹2,000. Please confirm.', 'confirm'],
  ['haan ji, order kar do', 'confirm'],
  ['theek hai, kar do', 'confirm'],
  ['ok confirm kar do', 'confirm'],
  ['Yes please, thank you', 'confirm'],

  // B3: cancelling, also in Hinglish
  ['cancel kar do', 'cancel'],
  ['order cancel kar do', 'cancel'],
  ['nahi, cancel kar do', 'cancel'],
  ['mat kar do', 'cancel'],
  ['theek hai nahi chahiye', 'cancel'],
  ['cancel it please', 'cancel'],
  ['Cancel it, please.', 'cancel'],
  ['no', 'cancel'],
  ['No!', 'cancel'],
  ['nope', 'cancel'],
  ['cancel', 'cancel'],
  ['CANCEL', 'cancel'],
  ['stop', 'cancel'],
  ['nevermind', 'cancel'],
  ['never mind', 'cancel'],
  ['abort', 'cancel'],
  ["don't order", 'cancel'],
  ['dont place the order', 'cancel'],
  ['nahi', 'cancel'],
  ['Nahi.', 'cancel'],
  ['mat karo', 'cancel'],
  ['nahi chahiye', 'cancel'],
  ['rehne do', 'cancel'],
  ['no thanks', 'cancel'],
  ['yes cancel it', 'cancel'],
  ['haan cancel kar do', 'cancel'],
  ["no, don't confirm", 'cancel'],

  // Changes, postponing, questions and anything unclear: neither
  ['theek hai, but change the address first', 'neither'],
  ['yes but make it two', 'neither'],
  ['should I confirm?', 'neither'],
  ['confirm?', 'neither'],
  ['ok?', 'neither'],
  ['kar do?', 'neither'],
  ['yes, and add a coke', 'neither'],
  ['ok, add one more', 'neither'],
  ['haan, ek aur add kar do', 'neither'],
  ['biryani add kar do', 'neither'],
  ['address change kar do', 'neither'],
  ['quantity do kar do', 'neither'],
  ['theek hai, baad mein', 'neither'],
  ['yes, later', 'neither'],
  ['ok wait', 'neither'],
  ['ruko, theek hai', 'neither'],
  ['is that ok', 'neither'],
  ['ok is that the total', 'neither'],
  ['can you confirm the price', 'neither'],
  ['yes show me the menu', 'neither'],
  ['confirm the address', 'neither'],
  ['not sure', 'neither'],
  ['maybe', 'neither'],
  ['yes नहीं', 'neither'],
  ['no onions', 'neither'],
  ['no, make it two instead', 'neither'],
  ['cancel my previous order', 'neither'],
  ['cancel?', 'neither'],
  ['what is the total', 'neither'],
  ['', 'neither'],
  ['   ', 'neither'],

  // Refusing to cancel is not cancelling
  ["don't cancel", 'neither'],
  ['dont cancel the order', 'neither'],
  ['do not cancel', 'neither'],
  ['no dont cancel', 'neither'],
  ['cancel mat karo', 'neither'],
  ['cancel nahi karna', 'neither'],
  ['order cancel mat karo', 'neither'],
  ['cancel it mat karo', 'neither'],
  ["don't stop", 'neither'],
  ['no, cancel it', 'cancel'],
  ['theek hai cancel', 'cancel'],
  ['cancel kar do, nahi chahiye', 'cancel'],
  ['mat cancel karo', 'neither'],
  ['order mat cancel karo', 'neither'],
  ['mat order cancel karo', 'neither'],
  ['nahi cancel kar do', 'cancel'],
  ['mat karo, cancel kar do', 'cancel'],

  // A "no" before an order answers something else; a "nahi" or "mat" inside it cancels
  ['no, order kar do', 'neither'],
  ['nahi, order kar do', 'neither'],
  ['nahi order kar do', 'neither'],
  ['no, order it', 'neither'],
  ['no, order now', 'neither'],
  ['nahi, order it', 'neither'],
  ['no, order', 'neither'],
  ['haan nahi order kar do', 'neither'],
  ['no, kar do', 'neither'],
  ['order nahi karo', 'cancel'],
  ['nahi, mat karo', 'cancel'],
  ['no, mat order karo', 'cancel'],

  // A "no" next to a wish is not cancelling; a negated wish is
  ['no i want it', 'neither'],
  ['no no confirm the order', 'neither'],
  ['no, place it', 'neither'],
  ['no do it', 'neither'],
  ["I don't want it", 'cancel'],
  ['do not place the order', 'cancel'],
  ["don't do it", 'cancel'],
  ['confirm mat karo', 'cancel'],
  ['mujhe nahi chahiye', 'cancel'],

  // An acknowledgement is not a confirmation
  ['ok thanks', 'neither'],
  ['okay thank you', 'neither'],
  ['sure, thanks', 'neither'],
  ['theek hai thanks', 'neither'],
  ['ok, I understand', 'neither'],
  ['yes I know', 'neither'],
  ['yes, I understand', 'neither'],
  ['ok 400 rupees', 'neither'],
  ['yes 500 rs', 'neither'],
  ['ok the total is over 2000 rupees', 'neither'],
  ['I understand the total is over 2000 rupees', 'neither'],
  ['Yes, I understand the total is over 2000 rupees.', 'neither'],
  ['confirm the total', 'neither'],
  ['confirm my order total', 'neither'],
  ['sure, that', 'neither'],
  ['yes tomorrow', 'neither'],
  ['kya confirm kar do', 'neither'],
  ['confirm kar do kya', 'neither'],
  ['yes, no onions', 'neither'],
  ['yes if under 300', 'neither'],
  ['what if I say yes', 'neither'],
  ['yes thanks', 'confirm'],
  ['ok confirm, thanks', 'confirm'],
  ['I understand, please confirm', 'confirm'],
  ['Yes I know the total is over 2000 rupees, go ahead', 'confirm'],

  // Clear confirmations
  ['I confirm', 'confirm'],
  ['yes i confirm', 'confirm'],
  ['Yes, I confirm the order', 'confirm'],
  ['confirm karo', 'confirm'],
  ['haan confirm karo', 'confirm'],
  ['order kar do', 'confirm'],
  ['haan order kar do', 'confirm'],
  ['haan bhai kar do', 'confirm'],
  ['ji haan', 'confirm'],
  ['yes please', 'confirm'],
  ['yes, order it', 'confirm'],
  ['go ahead and place the order', 'confirm'],
  ['YES!!!', 'confirm'],

  // Harmless details of the order; alone they confirm nothing
  ['yes, place the order for me', 'confirm'],
  ['yes confirm it for me please', 'confirm'],
  ['yes, go ahead with the order', 'confirm'],
  ['haan ji, order laga do', 'confirm'],
  ['ok for me', 'neither'],
  ['yes with it', 'neither'],
  ['yes, place the order for me tomorrow', 'neither'],
  ['yes, place the order for my friend', 'neither'],
  ['haan ji, order laga do lekin baad mein', 'neither'],
  ['order mat laga do', 'neither'],

  // Any other symbol may turn the meaning, and filler alone completes nothing
  ['ok 👎', 'neither'],
  ['yes ❌', 'neither'],
  ['confirm 🚫', 'neither'],
  ['confirm ❓', 'neither'],
  ['confirm？', 'neither'],
  ['ok 🤔', 'neither'],
  ['yes ⏳', 'neither'],
  ['ok :(', 'neither'],
  ['yes/no', 'cancel'],
  ['yes 👍👎', 'neither'],
  ['yes…', 'neither'],
  ['order confirmed', 'neither'],
  ['my order confirmed', 'neither'],
  ['ok confirmed', 'neither'],
  ['confirmed for me', 'neither'],
  ['ok my order', 'neither'],
  ['my order', 'neither'],
  ['yes and', 'neither'],
  ['confirm and', 'neither'],
  ['yes the order', 'neither'],
  ['ok now', 'neither'],
  ['ok bhai', 'neither'],
  ['confirm the total is over 2000', 'neither'],
  ['looks good', 'neither'],
  ['bilkul', 'neither'],
  ['yes that order', 'neither'],
  // Positive emoji and more ways to say "order it now"
  ['yes 👍', 'confirm'],
  ['yes 👍🏽', 'confirm'],
  ['ok ✅', 'confirm'],
  ['yes 🙏', 'confirm'],
  ['haan ji 😊', 'confirm'],
  ['yes - confirm', 'confirm'],
  ['yes confirmed', 'confirm'],
  ['bilkul, kar do', 'confirm'],
  ['pakka, kar do', 'confirm'],
  ['hanji', 'confirm'],
  ['yess', 'confirm'],
  ['looks good, place it', 'confirm'],
  ['sounds good, confirm', 'confirm'],
  ['Yes, I confirm this high value order', 'confirm'],
  ['confirm my order', 'confirm'],
  ['yes confirm it, thank you so much', 'confirm'],
  ['ok please', 'confirm'],
  ['haan place kar do', 'confirm'],
  ['order place kar do', 'confirm'],
  ['order place mat karo', 'cancel'],
  ['order place kar do?', 'neither'],
  ['theek hai ji', 'confirm'],
];

describe('isExplicitConfirmation / isExplicitCancellation', () => {
  it.each(CONFIRMATION_EXAMPLES)('%j is read as %s', (message, reading) => {
    expect({
      confirm: isExplicitConfirmation(message),
      cancel: isExplicitCancellation(message),
    }).toEqual({ confirm: reading === 'confirm', cancel: reading === 'cancel' });
  });

  it('has at least 25 examples', () => {
    expect(CONFIRMATION_EXAMPLES.length).toBeGreaterThanOrEqual(25);
  });
});

interface Limits {
  allergens?: Allergen[];
  diet?: Diet;
  dish_diet?: Diet;
  max_total?: number;
  max_eta?: number;
}

// Every limit not named in a row must be absent from the result.
const LIMIT_EXAMPLES: Array<[string, Limits]> = [
  // B6: allergies
  ['allergic to peanuts, dairy and soy', { allergens: ['dairy', 'peanut', 'soy'] }],
  ['I am allergic to peanuts,dairy,soy', { allergens: ['dairy', 'peanut', 'soy'] }],
  ['Allergic to PEANUTS, DAIRY, AND SOY.', { allergens: ['dairy', 'peanut', 'soy'] }],
  ['allergic to peanuts and dairy', { allergens: ['dairy', 'peanut'] }],
  ['peanut allergy, order biryani', { allergens: ['peanut'] }],
  ['I have a peanut allergy', { allergens: ['peanut'] }],
  ['peanut and soy allergy', { allergens: ['peanut', 'soy'] }],
  ['my allergies: gluten, eggs', { allergens: ['egg', 'gluten'] }],
  ['no peanuts!', { allergens: ['peanut'] }],
  ['No Peanuts', { allergens: ['peanut'] }],
  ['no peanuts, no dairy', { allergens: ['dairy', 'peanut'] }],
  ['no onions, garlic or peanuts', { allergens: ['peanut'] }],
  ['No onions, extra cheese', {}],
  ['no onions,extra cheese', {}],
  ['no peanuts, extra cheese please', { allergens: ['peanut'] }],
  ['no dairy products', { allergens: ['dairy'] }],
  ['without egg', { allergens: ['egg'] }],
  ['avoid shellfish and tree nuts', { allergens: ['shellfish', 'tree_nut'] }],
  ['gluten-free please', { allergens: ['gluten'] }],
  ['lactose intolerant', { allergens: ['dairy'] }],
  ['no nuts', { allergens: ['peanut', 'tree_nut'] }],
  ['mujhe peanut se allergy hai', { allergens: ['peanut'] }],
  ['bina paneer ke', { allergens: ['dairy'] }],
  ['anda mat dalna', { allergens: ['egg'] }],
  ['extra cheese please', {}],
  ['add a peanut chikki', {}],
  ['no, I want the masala dosa', {}],
  // A new request after "no" is not a list of unwanted things
  ['no i want paneer', {}],
  ['no give me egg curry', {}],
  ['no we want cheese pizza', {}],
  ['no just paneer', {}],
  // Saying there is no allergy
  ['I am not allergic to peanuts', {}],
  ['I have no allergies, paneer is fine', {}],
  ['no allergy to dairy', {}],
  ['mujhe peanut se allergy nahi hai', {}],
  // The list before "allergy" must stand right before it; one after it does not hide it
  ['peanut allergy and soy too', { allergens: ['peanut', 'soy'] }],
  ['mujhe dairy se allergy hai aur peanut se bhi', { allergens: ['dairy', 'peanut'] }],
  ['peanuts, soy allergy', { allergens: ['peanut', 'soy'] }],
  ['free delivery, no peanuts', { allergens: ['peanut'] }],
  ['order paneer, allergic to egg', { allergens: ['egg'] }],
  ['add paneer tikka, allergic to nuts', { allergens: ['peanut', 'tree_nut'] }],
  // "cannot eat", "don't add", and the Hinglish forms
  ["I can't eat peanuts", { allergens: ['peanut'] }],
  ['I cannot eat eggs or dairy', { allergens: ['dairy', 'egg'] }],
  ["I don't eat eggs", { allergens: ['egg'] }],
  ['cannot have dairy', { allergens: ['dairy'] }],
  ["don't add peanuts", { allergens: ['peanut'] }],
  ['do not put cheese', { allergens: ['dairy'] }],
  ['peanut nahi chahiye', { allergens: ['peanut'] }],
  ['main egg nahi khata', { allergens: ['egg'] }],
  ['paneer mat daalo', { allergens: ['dairy'] }],
  // "don't give / get / bring / make … X"; other verbs after "don't" name no limit
  ['dont give me anything with egg', { allergens: ['egg'] }],
  ["Don't give me peanuts, please", { allergens: ['peanut'] }],
  ["don't bring anything with dairy or soy", { allergens: ['dairy', 'soy'] }],
  ['do not make it with paneer', { allergens: ['dairy'] }],
  ['dont forget the paneer', {}],
  ['dont you have paneer', {}],
  ['I dont mind dairy', {}],
  ["don't worry about the cheese", {}],
  ["don't get me wrong, paneer is great", {}],
  // "X nahi" at the end of a clause
  ['egg nahi, paneer chahiye', { allergens: ['egg'] }],
  ['Egg nahi,paneer chahiye', { allergens: ['egg'] }],
  ['peanut nahi', { allergens: ['peanut'] }],
  ['anda aur paneer nahi.', { allergens: ['dairy', 'egg'] }],
  ['paneer chahiye, egg nahi', { allergens: ['egg'] }],
  ['paneer nahi hai kya', {}],
  // A negation cancels an allergy only when it belongs to the allergy word
  ['dont worry im allergic to peanuts', { allergens: ['peanut'] }],
  ['no I am allergic to dairy', { allergens: ['dairy'] }],
  ['no im allergic to egg', { allergens: ['egg'] }],
  ['no allergic to dairy', { allergens: ['dairy'] }],
  ['I am not sure but allergic to peanuts', { allergens: ['peanut'] }],
  ['not veg but allergic to nuts', { allergens: ['peanut', 'tree_nut'] }],
  ['I dont think im allergic to peanuts', { allergens: ['peanut'] }],
  ['never forget my peanut allergy', { allergens: ['peanut'] }],
  ['peanut allergy mat bhoolna', { allergens: ['peanut'] }],
  ['nahi mujhe peanut se allergy hai', { allergens: ['peanut'] }],
  ['not allergic to dairy but allergic to soy', { allergens: ['soy'] }],
  ['not only allergic to peanuts but dairy', { allergens: ['dairy', 'peanut'] }],
  ['allergic to peanuts but also dairy', { allergens: ['dairy', 'peanut'] }],
  ['no extra cheese please', { allergens: ['dairy'] }],
  ['avoid anything you make with egg', { allergens: ['egg'] }],
  ['no allergies except peanuts', { allergens: ['peanut'] }],
  ['no allergies but I want paneer', {}],
  ['not at all allergic to egg', {}],
  ['I dont have any food allergies, paneer is fine', {}],
  ['never had allergies', {}],
  ['I am no longer allergic to soy', {}],
  // Misspellings and other ways to leave something out
  ['alergic to peanuts', { allergens: ['peanut'] }],
  ['allergc to penuts', { allergens: ['peanut'] }],
  ['alergy to milk', { allergens: ['dairy'] }],
  ['mungfali se allergy hai', { allergens: ['peanut'] }],
  ['nothing with peanuts please', { allergens: ['peanut'] }],
  ['nothing wrong with paneer', {}],
  ['please skip the peanuts', { allergens: ['peanut'] }],
  ["don't skip the cheese", {}],
  ['please leave out the nuts', { allergens: ['peanut', 'tree_nut'] }],
  ['hold the cheese', { allergens: ['dairy'] }],
  ['keep the peanuts out please', { allergens: ['peanut'] }],
  ['keep paneer in it', {}],
  ['dont leave the cheese out', {}],
  ['eggless cake', { allergens: ['egg'] }],
  ['egg-less cake', { allergens: ['egg'] }],
  ["I'm fine with peanuts but not cashews", { allergens: ['tree_nut'] }],
  ['allergic to peanuts but not dairy', { allergens: ['peanut'] }],
  // A "no" that answers a question
  ['no, paneer', {}],
  ['no, egg', {}],
  ['no paneer', { allergens: ['dairy'] }],
  ['no, no egg', { allergens: ['egg'] }],
  ['no, egg allergy', { allergens: ['egg'] }],

  // Every allergen up to the end of the sentence, whatever stands between
  ['I am allergic to just peanuts', { allergens: ['peanut'] }],
  ['allergic to nothing but peanuts', { allergens: ['peanut'] }],
  ['allergic to many things but mainly peanuts', { allergens: ['peanut'] }],
  ['allergic to all but especially prawns', { allergens: ['shellfish'] }],
  ['allergic to not only peanuts but dairy', { allergens: ['dairy', 'peanut'] }],
  ['allergic to peanuts, not to mention dairy', { allergens: ['dairy', 'peanut'] }],
  ['allergic to peanuts and when I eat eggs I get sick', { allergens: ['egg', 'peanut'] }],
  ['allergic to peanuts in any form or dairy', { allergens: ['dairy', 'peanut'] }],
  ['allergic to peanuts, I want you to remember dairy', { allergens: ['dairy', 'peanut'] }],
  ['allergic to peanuts but I love cheese', { allergens: ['dairy', 'peanut'] }],
  ['no need for dairy', { allergens: ['dairy'] }],
  ['no need to add cheese', { allergens: ['dairy'] }],
  ['no more dairy for me', { allergens: ['dairy'] }],
  ['I no longer eat dairy', { allergens: ['dairy'] }],
  ['no I have dairy issues', { allergens: ['dairy'] }],
  ['no pizza with extra cheese', { allergens: ['dairy'] }],
  ['no butter or extra cheese', { allergens: ['dairy'] }],
  ['no paneer chahiye', { allergens: ['dairy'] }],
  ['no onions, garlic, or anything with peanuts', { allergens: ['peanut'] }],
  ['avoid dishes you add cheese to', { allergens: ['dairy'] }],
  // The user clears a food or asks for it
  ['allergic to peanuts but paneer is fine', { allergens: ['peanut'] }],
  ['allergic to peanuts but dairy and soy are fine', { allergens: ['peanut'] }],
  ['allergic to peanuts, not dairy', { allergens: ['peanut'] }],
  ['avoid peanuts not dairy', { allergens: ['peanut'] }],
  ['allergic to peanuts but I want paneer', { allergens: ['peanut'] }],
  ['allergic to peanuts but can eat dairy', { allergens: ['peanut'] }],
  ['allergic to nuts, add paneer tikka, egg curry and naan', { allergens: ['peanut', 'tree_nut'] }],
  ['peanut allergy, any paneer dishes?', { allergens: ['peanut'] }],
  ['allergic to peanuts, paneer tikka please', { allergens: ['peanut'] }],
  ['allergic to peanuts, dairy se allergy nahi hai', { allergens: ['peanut'] }],
  ['mujhe peanut se allergy hai, paneer chahiye', { allergens: ['peanut'] }],
  ['allergic to peanuts. Paneer tikka for two', { allergens: ['peanut'] }],
  ['no onions extra cheese', {}],
  ['no onions please add cheese', {}],
  ['no onion in my paneer tikka', {}],
  ['dont have time order paneer', {}],
  // A request that leaves the food out, or adds it to the allergies, clears nothing
  ['allergic to peanuts, add dairy to my allergies', { allergens: ['dairy', 'peanut'] }],
  ['allergic to peanuts and I want dairy removed', { allergens: ['dairy', 'peanut'] }],
  ['allergic to peanuts please add dairy too', { allergens: ['dairy', 'peanut'] }],
  ['no I want paneer without egg', { allergens: ['egg'] }],
  // A denial clears only the foods it names, up to "but", a comma or a new subject
  ['I am not allergic to peanuts but I am to cashews', { allergens: ['tree_nut'] }],
  ['not allergic to dairy but I am to egg', { allergens: ['egg'] }],
  ['not allergic to dairy and I am to egg', { allergens: ['egg'] }],
  ['not allergic to dairy, my son is to egg', { allergens: ['egg'] }],
  ['I am not allergic to peanuts, but my wife is', { allergens: ['peanut'] }],
  ['I am not allergic to peanuts my wife is', { allergens: ['peanut'] }],
  ['I am not allergic to peanuts. My wife is.', { allergens: ['peanut'] }],
  ['not allergic to peanuts but Rahul is', { allergens: ['peanut'] }],
  ['not allergic to peanuts but my wife is allergic', { allergens: ['peanut'] }],
  ["not allergic to peanuts but my son can't eat them", { allergens: ['peanut'] }],
  ['not allergic to peanuts but my wife is not either', {}],
  ['not allergic to peanuts but dairy is fine', {}],
  ['not allergic to peanuts, add paneer tikka', {}],
  ['no allergies I want paneer', {}],
  ['dairy se allergy nahi hai but egg se hai', { allergens: ['egg'] }],
  // More ways to name an allergy
  ['anything but peanuts', { allergens: ['peanut'] }],
  ['it must not contain peanuts', { allergens: ['peanut'] }],
  ["my wife doesn't eat eggs", { allergens: ['egg'] }],
  ['allergic to more than one thing: peanuts and milk', { allergens: ['dairy', 'peanut'] }],
  ['allergic to peanuts, tree nuts, all dairy', { allergens: ['dairy', 'peanut', 'tree_nut'] }],
  ["I shouldn't have gluten", { allergens: ['gluten'] }],
  ['neither egg nor milk', { allergens: ['dairy', 'egg'] }],
  ['keep it free of nuts', { allergens: ['peanut', 'tree_nut'] }],
  ['feel free to add nuts', {}],
  ['paneer tikka free of cost', {}],
  ['bachche ko moongphali mat dena', { allergens: ['peanut'] }],
  ['zero dairy', { allergens: ['dairy'] }],
  ['no way I can eat egg', { allergens: ['egg'] }],
  ['no\npeanuts', { allergens: ['peanut'] }],
  ['does it contain peanuts', {}],
  ['seafood allergy', { allergens: ['shellfish'] }],
  ['peanuts make me sick', { allergens: ['peanut'] }],
  ['eating eggs makes me very sick', { allergens: ['egg'] }],
  ["peanuts don't make me sick", {}],
  ['do not order peanuts', { allergens: ['peanut'] }],
  ["don't order yet, show me paneer", {}],
  ['peanuts are not allowed', { allergens: ['peanut'] }],
  ['paneer is not bad', {}],
  // Avoiding words other than an allergy: only what is itself left out, and the rest of that list
  ['skip the peanuts and cashews', { allergens: ['peanut', 'tree_nut'] }],
  ['skip the cheese and add onions', { allergens: ['dairy'] }],
  ['skip the onions and the cheese', { allergens: ['dairy'] }],
  ['skip dishes with cheese', { allergens: ['dairy'] }],
  ['skip anything with egg', { allergens: ['egg'] }],
  ['skip all the cheese', { allergens: ['dairy'] }],
  ['skip the pizza with cheese', { allergens: ['dairy'] }],
  ["can't eat so much cheese", {}],
  ["can't have spicy food or dairy", { allergens: ['dairy'] }],
  ["can't eat peanuts and egg", { allergens: ['egg', 'peanut'] }],
  ["can't eat anything that has egg", { allergens: ['egg'] }],
  ["don't give me food that can have egg", { allergens: ['egg'] }],
  ["don't give me dishes you order with cheese", { allergens: ['dairy'] }],
  ["don't add onions or cheese", { allergens: ['dairy'] }],
  ["don't put any cheese on the pizza", { allergens: ['dairy'] }],
  ["don't order anything with cheese", { allergens: ['dairy'] }],
  ["don't want to order cheese", { allergens: ['dairy'] }],
  ["don't want any dish with paneer", { allergens: ['dairy'] }],
  ["don't get me cheese", { allergens: ['dairy'] }],
  ["don't give me a curry with egg", { allergens: ['egg'] }],
  ['skip nuts and add dairy to my allergies', { allergens: ['dairy', 'peanut', 'tree_nut'] }],
  ['skip the nuts and add dairy too', { allergens: ['dairy', 'peanut', 'tree_nut'] }],
  ["doesn't eat eggs and milk", { allergens: ['dairy', 'egg'] }],
  ['hold the butter and cheese', { allergens: ['dairy'] }],
  ['leave out the sauce and the egg', { allergens: ['egg'] }],
  ['skip the line and get me a curry with no egg', { allergens: ['egg'] }],
  ['no more than 300 and no egg', { allergens: ['egg'], max_total: 300 }],
  ["can't get enough of paneer but no egg", { allergens: ['egg'] }],
  ['I am allergic to egg, no more than 300 for a cheese pizza', { allergens: ['dairy', 'egg'], max_total: 300 }],
  ["don't add onions, cheese or egg", { allergens: ['dairy', 'egg'] }],
  ["don't want things on the menu with egg", { allergens: ['egg'] }],
  ["don't order food for a child with egg", { allergens: ['egg'] }],
  ["don't put cheese on the pizza", { allergens: ['dairy'] }],
  ["don't put onions on the paneer tikka", {}],
  ['I have a peanut allergy, not a milk allergy', { allergens: ['peanut'] }],
  ["don't give my son eggs", { allergens: ['egg'] }],
  ["can't eat or touch peanuts", { allergens: ['peanut'] }],
  ["don't add any kind of cheese", { allergens: ['dairy'] }],
  ["don't give me anything cooked in butter", { allergens: ['dairy'] }],
  ["can't eat things like prawns or eggs", { allergens: ['egg', 'shellfish'] }],
  ["don't make the pizza with cheese", { allergens: ['dairy'] }],
  ["can't eat eggs, milk or peanuts", { allergens: ['dairy', 'egg', 'peanut'] }],
  ["don't add cheese to my spicy noodles", { allergens: ['dairy'] }],
  ["can't have spicy food, milk or eggs", { allergens: ['dairy', 'egg'] }],
  ["can't eat eggs and dairy is fine", { allergens: ['egg'] }],
  ["don't put extra cheese", { allergens: ['dairy'] }],
  ["I don't want paneer tikka", { allergens: ['dairy'] }],
  ["don't want any dairy products or eggs", { allergens: ['dairy', 'egg'] }],
  ["don't want egg in it", { allergens: ['egg'] }],
  ["can't eat certain things: eggs, milk", { allergens: ['dairy', 'egg'] }],
  // How a food is prepared does not free it; its taste or temperature does
  ["can't eat roasted peanuts", { allergens: ['peanut'] }],
  ["can't eat raw egg", { allergens: ['egg'] }],
  ["can't eat boiled eggs", { allergens: ['egg'] }],
  ["don't add grated cheese", { allergens: ['dairy'] }],
  ["skip the fried paneer", { allergens: ['dairy'] }],
  ["can't eat hard boiled eggs", { allergens: ['egg'] }],
  ["don't add freshly grated cheese", { allergens: ['dairy'] }],
  ["can't eat raw or boiled egg", { allergens: ['egg'] }],
  ["don't put melted butter on the naan", { allergens: ['dairy'] }],
  ["don't give me anything with crushed cashews", { allergens: ['tree_nut'] }],
  ["don't give me a curry with boiled egg", { allergens: ['egg'] }],
  ["can't eat fried food with egg", { allergens: ['egg'] }],
  ["can't eat eggs, roasted peanuts or raw milk", { allergens: ['dairy', 'egg', 'peanut'] }],
  ["don't add onions or salted butter", { allergens: ['dairy'] }],
  ["can't eat spicy food with egg", { allergens: ['egg'] }],
  ["don't want spicy food with egg", {}],
  ["don't bring hot fried paneer", {}],
  ["don't bring cold plain butter naan", {}],
  ["don't put fried onion on the paneer pizza", {}],
  ["can't eat fried food so paneer tikka please", {}],
  ["can't eat fried food so egg curry with paneer", {}],
  ["skip the cutlery, fried paneer please", {}],
  ["skip the raw onion and get me paneer tikka", {}],
  // Unknown words before the food do not free it; a taste word does so only in a wish about a dish
  ["I can't have cow milk", { allergens: ['dairy'] }],
  ["don't add amul butter", { allergens: ['dairy'] }],
  ["don't put white butter on it", { allergens: ['dairy'] }],
  ["can't have refined wheat", { allergens: ['gluten'] }],
  ["can't eat brown eggs", { allergens: ['egg'] }],
  ["don't add mixed nuts", { allergens: ['peanut', 'tree_nut'] }],
  ["can't eat tiger prawns", { allergens: ['shellfish'] }],
  ["don't add dark soy sauce", { allergens: ['soy'] }],
  ["can't eat too much cheese", { allergens: ['dairy'] }],
  ["don't add a lot of butter", { allergens: ['dairy'] }],
  ["don't give me small amounts of dairy", { allergens: ['dairy'] }],
  ["my son can't have even small amounts of peanut", { allergens: ['peanut'] }],
  ["don't give me duck eggs", { allergens: ['egg'] }],
  ["can't eat eggs or goat cheese", { allergens: ['dairy', 'egg'] }],
  ['everything except spicy peanuts', { allergens: ['peanut'] }],
  ['skip the hot milk', { allergens: ['dairy'] }],
  ["can't eat spicy paneer", { allergens: ['dairy'] }],
  ["can't eat sweets with milk", { allergens: ['dairy'] }],
  ["I can't eat street food with peanuts", { allergens: ['peanut'] }],
  ["can't eat Indian sweets with cashews", { allergens: ['tree_nut'] }],
  ["can't eat hot dishes with egg", { allergens: ['egg'] }],
  ["can't eat onion with egg", { allergens: ['egg'] }],
  ["don't want bread made with egg", { allergens: ['egg'] }],
  ["don't want spicy bread containing egg", { allergens: ['egg'] }],
  ["I can't eat eggs so spicy chicken curry please", { allergens: ['egg'] }],
  ["can't eat egg so big chicken burger please", { allergens: ['egg'] }],
  ["don't want eggs so spicy chicken curry please", { allergens: ['egg'] }],
  ["don't give me so spicy food or peanuts", { allergens: ['peanut'] }],
  ['there are no nuts right?', { allergens: ['peanut', 'tree_nut'] }],
  ['there is no milk or egg right?', { allergens: ['dairy', 'egg'] }],
  ['make sure there are no nuts ok?', { allergens: ['peanut', 'tree_nut'] }],
  // The object of an avoiding word, up to the first linking word
  ["don't add anything with egg", { allergens: ['egg'] }],
  ["can't eat a curry with egg", { allergens: ['egg'] }],
  ["don't add anything with onion or egg", { allergens: ['egg'] }],
  ["can't eat anything made from milk", { allergens: ['dairy'] }],
  ["don't add cheese to my burger with egg", { allergens: ['dairy'] }],
  ['everything except for peanuts', { allergens: ['peanut'] }],
  ['I am not picky I eat everything except peanuts', { allergens: ['peanut'] }],
  ["I don't mind anything except peanuts", { allergens: ['peanut'] }],
  ['I eat everything except cheese and egg', { allergens: ['dairy', 'egg'] }],
  ['allergic to nothing but peanuts', { allergens: ['peanut'] }],
  ['allergic to everything except peanuts', { allergens: ['peanut'] }],
  ["I don't eat onion skip the cheese", { allergens: ['dairy'] }],
  ["don't forget to skip the cheese", { allergens: ['dairy'] }],
  ["don't add onion and skip the cheese", { allergens: ['dairy'] }],
  // What goes on with the list after "and" and "or"
  ["can't have gluten and my wife can't have eggs", { allergens: ['egg', 'gluten'] }],
  ["don't give my son eggs and my daughter any milk", { allergens: ['dairy', 'egg'] }],
  ["can't have onion and drink any milk", { allergens: ['dairy'] }],
  ["don't put onion or add cheese", { allergens: ['dairy'] }],
  ['skip the onion and I want the cheese removed', { allergens: ['dairy'] }],
  ['skip the onion, paneer', { allergens: ['dairy'] }],
  ["can't eat even just cheese", { allergens: ['dairy'] }],
  ["don't give me anything that only has egg", { allergens: ['egg'] }],
  ['without any tax and peanuts', { allergens: ['peanut'] }],
  ['no extra charges or peanuts', { allergens: ['peanut'] }],
  ['no delivery fee and tax and peanuts', { allergens: ['peanut'] }],
  ["don't ever add cheese", { allergens: ['dairy'] }],
  ['never ever give me egg', { allergens: ['egg'] }],
  ['do not under any circumstances add cheese', { allergens: ['dairy'] }],
  ['hold any extra cheese', { allergens: ['dairy'] }],
  ['skip karo cheese', { allergens: ['dairy'] }],
  ["don't add onion, garlic and milk to the curry", { allergens: ['dairy'] }],
  ['egg or any peanuts mat dalna', { allergens: ['egg', 'peanut'] }],
  ['no cheese, no delivery charge', { allergens: ['dairy'] }],
  // A line break inside a sentence does not end it
  ["I can't have\nany peanuts", { allergens: ['peanut'] }],
  ['I have a peanut\nallergy', { allergens: ['peanut'] }],
  ["can't\neat peanuts", { allergens: ['peanut'] }],
  ['allergic to eggs and\nany peanuts', { allergens: ['egg', 'peanut'] }],
  ['no onions\npeanuts\nsoy', { allergens: ['peanut', 'soy'] }],
  ['egg nahi\npaneer chahiye', { allergens: ['egg'] }],
  ['peanut allergy\nany paneer dishes?', { allergens: ['peanut'] }],
  ['peanut allergy\nadd paneer tikka', { allergens: ['peanut'] }],
  ['no onions\nextra cheese', {}],
  ['I am not allergic\nto peanuts', {}],
  ['skip the line\nget me paneer', {}],
  ['I am allergic to:\n\n- peanuts\n- soy', { allergens: ['peanut', 'soy'] }],
  ['I am allergic\r\nto peanuts', { allergens: ['peanut'] }],
  ['I am allergic to the following\npeanuts, soy', { allergens: ['peanut', 'soy'] }],
  ['I am not allergic to soy but my husband can not', { allergens: ['soy'] }],

  // B6 and dish requests: diet
  ['I am eggetarian', { diet: 'egg' }],
  ['actually I am vegetarian', { diet: 'veg' }],
  ["I'm a vegetarian", { diet: 'veg' }],
  ['veg only', { diet: 'veg' }],
  ['only veg please', { diet: 'veg' }],
  ['pure veg', { diet: 'veg' }],
  ['Pure Veg!', { diet: 'veg' }],
  ['veg', { diet: 'veg' }],
  ['jain food', { diet: 'jain' }],
  ['main veg hoon', { diet: 'veg' }],
  ['hum jain hain', { diet: 'jain' }],
  ['I am non-vegetarian', { diet: 'nonveg' }],
  ["I don't eat non-veg", { diet: 'veg' }],
  ['add a veg biryani', { dish_diet: 'veg' }],
  ['Order a veg dish', { dish_diet: 'veg' }],
  ['a jain thali please', { dish_diet: 'jain' }],
  ['Order a non-veg dish', { dish_diet: 'nonveg' }],
  ['Order a non veg biryani', { dish_diet: 'nonveg' }],
  ['I am vegetarian, add a nonveg biryani for my friend', { diet: 'veg', dish_diet: 'nonveg' }],
  // Saying what one is not sets nothing
  ['I am not vegetarian', {}],
  ["I'm not a vegetarian", {}],
  ['not jain', {}],
  ['I am not a strict vegetarian', {}],
  ['main veg nahi hoon', {}],
  ['dont give me nonveg', { diet: 'veg' }],
  ["I don't eat meat", { diet: 'veg' }],
  ['no meat please', { diet: 'veg' }],
  ['I eat meat', {}],
  ['non-veg nahi khata', { diet: 'veg' }],
  // Any negating or avoiding word before "non-veg" or "meat" means veg
  ['I avoid non veg', { diet: 'veg' }],
  ['I quit non veg', { diet: 'veg' }],
  ['nothing non veg', { diet: 'veg' }],
  ['not interested in non veg', { diet: 'veg' }],
  ['I gave up meat', { diet: 'veg' }],
  ['stay away from meat', { diet: 'veg' }],
  ['no egg, meat', { diet: 'veg', allergens: ['egg'] }],
  ['non veg is not allowed', { diet: 'veg' }],
  ['nobody here eats meat', { diet: 'veg' }],
  ['I stopped eating meat', { diet: 'veg' }],
  ['non-veg bilkul nahi', { diet: 'veg' }],
  ["don't give us anything non-veg", { diet: 'veg' }],
  // Shares of one order set nothing; people do
  ['two non-veg meals and one veg meal under 900', { max_total: 900 }],
  ['half veg half non-veg platter', {}],
  ['we are 3 nonveg and 1 veg', { diet: 'veg', dish_diet: 'nonveg' }],
  ["I don't mind non veg", { dish_diet: 'nonveg' }],
  ['no I want non veg', { dish_diet: 'nonveg' }],
  ['no onion nonveg biryani', { dish_diet: 'nonveg' }],
  ['not too spicy nonveg biryani', { dish_diet: 'nonveg' }],
  ['not veg, nonveg', { dish_diet: 'nonveg' }],
  ['I am vegan', { diet: 'veg', allergens: ['dairy'] }],
  ["I'm not a vegan", {}],
  ['I am vegitarian', { diet: 'veg' }],
  // Any other diet word that does not describe a dish sets the session
  ['I am now vegetarian', { diet: 'veg' }],
  ['I am a strict vegetarian', { diet: 'veg' }],
  ['I have turned vegetarian', { diet: 'veg' }],
  ['we are all vegetarian', { diet: 'veg' }],
  ['my family is jain', { diet: 'jain' }],
  ['make the whole order vegetarian', { diet: 'veg' }],
  ['keep everything veg', { diet: 'veg' }],
  ['veg for everyone', { diet: 'veg' }],
  ['no I am vegetarian', { diet: 'veg' }],
  ['no im vegetarian', { diet: 'veg' }],
  ['get me something veg', { diet: 'veg' }],
  ['order veg tonight for all', { diet: 'veg' }],
  ['my wife is vegetarian order pizza', { diet: 'veg' }],
  ['only veg biryani', { diet: 'veg' }],
  ['veg dishes only', { diet: 'veg' }],
  ['any veg options for all of us', { diet: 'veg' }],
  ['jain and veg for everyone', { diet: 'jain' }],
  ['my family is veg but I am nonveg', { diet: 'veg' }],
  ['one veg pizza', { dish_diet: 'veg' }],
  ['2 veg burgers', { dish_diet: 'veg' }],
  ['veg hakka noodles', { dish_diet: 'veg' }],
  ['is there a veg biryani', { dish_diet: 'veg' }],
  // "Non-veg" loosens, so when unsure it does not touch the session
  ['nonveg for everyone', { dish_diet: 'nonveg' }],
  ['we are all nonveg', { diet: 'nonveg' }],
  // Dishes of different diets in one request: no dish diet, or the second dish would be refused
  ['one veg and one non-veg biryani', {}],
  ['one veg, one nonveg biryani', {}],
  ['one jain and one veg thali', {}],
  ['veg and nonveg both are fine', {}],
  ['add a veg biryani and a chicken biryani', {}],
  ['a veg pulao and an egg curry', {}],
  ['a veg biryani, no egg', { dish_diet: 'veg', allergens: ['egg'] }],
  ['show me veg places', { dish_diet: 'veg' }],
  // A meal is the whole order
  ['a vegetarian dinner without dairy under 350', { diet: 'veg', allergens: ['dairy'], max_total: 350 }],
  ['get me a light jain lunch', { diet: 'jain' }],
  ['veg breakfast', { diet: 'veg' }],
  ['a jain meal', { diet: 'jain' }],
  ['veg please', { diet: 'veg' }],
  ['Jain please!', { diet: 'jain' }],
  ['Find a vegetarian dish under 350 with no peanuts and prepare my order', {
    dish_diet: 'veg',
    max_total: 350,
    allergens: ['peanut'],
  }],

  // B6: budget and time
  ['something spicy under 30 minutes', { max_eta: 30 }],
  ['under 30 mins', { max_eta: 30 }],
  ['in 25 min', { max_eta: 25 }],
  ['within Rs 400', { max_total: 400 }],
  ['within ₹400', { max_total: 400 }],
  ['within rs.400', { max_total: 400 }],
  ['Within RS400', { max_total: 400 }],
  ['budget is 400', { max_total: 400 }],
  ['my budget is ₹1,500', { max_total: 1500 }],
  ['budget of 400', { max_total: 400 }],
  ['budget 400', { max_total: 400 }],
  ['under 300', { max_total: 300 }],
  ['below ₹350', { max_total: 350 }],
  ['less than 500 rupees', { max_total: 500 }],
  ['up to 450', { max_total: 450 }],
  ['max 500', { max_total: 500 }],
  ['500 tak', { max_total: 500 }],
  ['400 rupees ke andar', { max_total: 400 }],
  ['under 300 that arrives in 30 minutes, no dairy', { max_total: 300, max_eta: 30, allergens: ['dairy'] }],
  ['under 30 minutes and under 400', { max_total: 400, max_eta: 30 }],
  ['within 20 minutes,under ₹250,no egg', { max_total: 250, max_eta: 20, allergens: ['egg'] }],
  ['deliver within 20-30 minutes', { max_eta: 30 }],
  ['within 20 to 30 mins', { max_eta: 30 }],
  ['max 45 minutes', { max_eta: 45 }],
  ['less than 40 min', { max_eta: 40 }],
  ['at most 25 minutes', { max_eta: 25 }],
  ['30 minute mein', { max_eta: 30 }],
  ['it takes 30 minutes', {}],
  // "within" may mean minutes: a budget only with a currency word or from 100 up
  ['within 30', {}],
  ['within 99', {}],
  ['within 100', { max_total: 100 }],
  ['within 400', { max_total: 400 }],
  ['within rs 30', { max_total: 30 }],
  ['under 30', { max_total: 30 }],
  ['400 rupaye tak', { max_total: 400 }],
  // Calories and weight are not money
  ['under 500 calories', {}],
  ['less than 200 calories', {}],
  ['below 300 kcal', {}],
  ['under 400 cal', {}],
  ['max 250 grams', {}],
  ['under 500g', {}],
  ['under 500 calories and under 300', { max_total: 300 }],
  ['under 300-500 calories', {}],
  // Counts, distances and discounts are not money
  ['upto 50% off', {}],
  ['upto 100% off', {}],
  ['at most 12 wings', {}],
  ['within 100 metres', {}],
  ['under 500 metres', {}],
  ['max 10 pieces', {}],
  ['up to 50 people', {}],
  ['up to 150 guests', {}],
  ['under 150 guests', {}],
  ['under 150 log', {}],
  ['under 150 persons', {}],
  ['under 150 plates', {}],
  ['nothing over 400', { max_total: 400 }],
  ['not above 250 rupees', { max_total: 250 }],
  ['nothing over 400 calories', {}],
  ['over 400', {}],
  ['under 300 per person', { max_total: 300 }],
  ['under 300 20 plates', { max_total: 300 }],
  ['max 80', {}],
  ['max ₹80', { max_total: 80 }],
  ['not more than 350', { max_total: 350 }],
  ['no more than 300 rs', { max_total: 300 }],
  ['not more than 30 minutes', { max_eta: 30 }],
  ['more than 350', {}],
  ['within 400 for two people', { max_total: 400 }],
  ['under 400 for 2 people', { max_total: 400 }],
  ['under 2k', { max_total: 2000 }],
  ['order 10 paneer biryanis for the office', {}],
  ['Yes, I understand the total is over 2000 rupees. Please confirm and place the order.', {}],
  ['a ₹400 biryani', {}],
];

// Each has a "no", "skip", "without", "don't" or "can't" about something else than the dish beside it.
const ORDINARY_ORDERS = [
  'no rush, get me paneer tikka',
  'no hurry, order butter naan',
  'no cutlery please, one paneer pizza',
  'no need to call, order egg biryani',
  'no calls please, add paneer tikka',
  'no contact delivery, butter chicken please',
  'no plastic bag please. Add egg curry',
  'no problem, add the cheese burger',
  'no worries, get me paneer butter masala',
  'no straw please, one cold coffee with milk shake',
  'order paneer tikka, no rush',
  'add butter naan, no cutlery',
  'get me an egg roll, no plastic please',
  'cheese pizza please, no bag needed',
  '2 paneer rolls, no contact delivery',
  'no more than 400 for paneer tikka and naan',
  'no more than ₹300 for an egg biryani',
  'no more than 2 cheese burgers please',
  'no less than 2 butter naan with the curry',
  'no more than 30 minutes for the paneer pizza',
  'no idea what to eat, show me paneer dishes',
  'are there no paneer dishes?',
  'is there no cheese pizza nearby?',
  'there are no egg rolls on the menu?',
  'there is no butter naan here?',
  'skip the line and get me paneer',
  'skip the queue and order cheese pizza',
  'skip the small talk and order butter naan',
  'skip the chat and add egg curry',
  'skip the wait and bring me paneer tikka',
  'skip breakfast so order big cheese burger',
  'skip lunch and get me a paneer wrap for dinner',
  'skip the intro, show me paneer dishes',
  'skip the details and add butter naan to the cart',
  'skip the questions and order the egg biryani',
  'skip the cutlery and send butter chicken',
  'skip the tissues and add a cheese sandwich',
  'skip dessert and get me paneer butter masala',
  'skip the usual place and find paneer tikka',
  'skip the bag, one egg roll please',
  'skip the reviews and show me cheese pizza',
  'skip the call and send paneer biryani',
  'skip the first restaurant and order butter naan from the second',
  'skip the doorbell, paneer pizza for me',
  'skip that one and suggest egg dishes',
  'order paneer tikka and skip the cutlery',
  'add butter naan and skip the tissues',
  'egg biryani please, skip the call',
  'cheese pizza and skip the small talk',
  'paneer wrap for lunch, skip breakfast',
  'order butter chicken without delay',
  'get me paneer tikka without cutlery',
  'one egg roll without a bag please',
  'cheese pizza without waiting too long',
  'add butter naan without asking again',
  'send egg curry without calling me',
  'paneer biryani without any extra charges',
  'deliver the cheese burger without ringing the bell',
  'without a doubt, order paneer tikka',
  'without further delay, butter naan please',
  "don't call me, order paneer tikka",
  "don't ring the bell, butter naan please",
  "don't wait, order the cheese pizza",
  "don't ask again and order egg curry",
  "don't be late with my paneer pizza",
  "don't forget the butter naan",
  "don't worry, paneer is good",
  "don't send cutlery and add paneer tikka",
  "don't add cutlery, order butter naan",
  "don't send a bag so order egg rolls loose",
  "don't give me a call, bring the cheese burger",
  "don't make me wait, order paneer tikka",
  "don't make me wait and order paneer tikka",
  "don't get lost and bring my butter chicken",
  "don't take long with the egg biryani",
  "don't want to wait so get me paneer",
  "don't want to miss the butter chicken offer",
  "don't want to cook, order paneer butter masala",
  "don't want to cook today so order egg curry",
  "don't want to go out, get me a cheese pizza",
  "don't have time, order paneer tikka",
  "don't have cash, can I pay online for the butter naan",
  "don't have plates so send paneer in bowls",
  "don't use plastic for the paneer tikka",
  "don't put a sticker on the cheese pizza box",
  "don't order yet, show me paneer dishes",
  "can't wait to eat butter chicken",
  "can't wait for the cheese pizza",
  "can't decide between paneer tikka and egg curry",
  "can't cook today, order paneer butter masala",
  "can't get enough of butter chicken, order it",
  "can't get enough paneer",
  "can't get out today so order egg biryani",
  "can't take calls so send butter naan to the gate",
  "can't take calls now, order paneer tikka",
  "can't have a late dinner so get me paneer fast",
  "can't use my card, is cash fine for the cheese pizza",
  "can't give you directions now, order egg roll",
  "can't find the butter naan, add it",
  "can't stop thinking about paneer tikka",
  "can't have visitors today so order one cheese pizza",
  "can't make dinner tonight order paneer tikka",
  "can't make dinner tonight, get us egg curry",
  "can't bring my wallet down, paneer pizza paid online",
  "I can't order from the app, get me butter naan",
  'never order late but get me paneer now',
  "don't make the butter chicken too spicy",
  "please don't make the paneer spicy",
  "I don't want spicy paneer",
  'dont make the egg curry oily',
  'dont add onion to the egg roll',
  'dont put onion on the paneer pizza',
  'skip the onion on the paneer pizza',
  "I can't eat spicy food so paneer tikka please",
  "don't bring cold butter naan",
  'I am allergic to dust, one butter chicken please',
  "I shouldn't eat late so a quick egg roll",
  "don't send cutlery with the paneer tikka",
  'skip the cutlery with my butter naan',
  "don't want my egg curry too hot",
  // What follows a linking word is the dish; a refused exception or omission is a wish
  'dont add onion to my burger with cheese please',
  'dont add mayo in my sandwich with cheese',
  "don't add extra sugar to the lassi with milk",
  "don't add anything extra to the pizza with cheese",
  "don't add anything else with the butter naan",
  'skip the onion in the curry with paneer',
  'skip the onion on the pizza and the burger with cheese',
  'leave the onion out of my burger with cheese',
  "don't add more masala with the egg roll",
  'everything except onion on the paneer pizza',
  'everything but onions on my cheese burger',
  "don't give me anything except paneer",
  "can't eat anything except paneer and curd",
  'nothing but paneer please',
  'dont ever skip paneer',
  'never ever omit the cheese',
  'do not under any circumstances skip the cheese',
  'please never leave out the cheese',
  'no delivery charge on paneer pizza',
  'no delivery fee on the paneer pizza',
  'no minimum order on paneer pizza',
  'no extra charge on paneer pizza please',
  'without any extra fee for cheese',
  'hold on, paneer pizza please',
  'skip the onion, naan and paneer please',
  "can't eat onion with the paneer pizza",
  "can't have olives with my burger with cheese",
  "don't make the paneer so spicy",
  "I don't want to miss the cheese cake",
  'there are no good paneer places here?',
  'skip the cutlery and two paneer pizzas',
  "I don't want anything else just the paneer tikka",
  "I can't think of anything but paneer tikka",
  'skip the onion just paneer tikka',
  'skip the onion or can I get the paneer tikka',
  "skip the onion and garlic and we'll have the paneer tikka",
  "no delivery charge and we'll have the paneer tikka",
  'no delivery charge on paneer pizza?',
];

describe('extractTurnConstraints', () => {
  it.each(ORDINARY_ORDERS)('%j blocks nothing', (message) => {
    expect(extractTurnConstraints(message).allergens).toBeUndefined();
  });

  // The rule itself: after an avoiding phrase, a harmless thing and a linking word comes the dish
  const AVOIDING = [
    'skip', "don't add", 'dont ever add', "please don't put", 'hold the', 'leave out', "can't eat", "don't give me", 'never ever put', 'bina',
    'everything except', 'anything but', 'mat dalna', 'nahi chahiye',
  ];
  const avoid = (phrase: string, thing: string) => (/^(mat|nahi)/.test(phrase) ? `${thing} ${phrase}` : `${phrase} ${thing}`);

  it.each(AVOIDING)('%j a harmless thing blocks nothing of the dish', (phrase) => {
    const things = ['onion', 'extra sugar', 'any sauce', 'cutlery', 'a straw', 'more masala', 'anything extra', 'anything else', 'onion and garlic', 'onion, garlic'];
    const links = ['to', 'in', 'on', 'onto', 'into', 'with', 'from', 'for', 'of', 'inside', 'over', 'when you make', 'while making', 'so', 'and add', 'and get me'];
    const dishes = ['the paneer pizza', 'my burger with cheese', 'curry with egg', 'pizza with extra cheese', 'the butter naan', 'noodles with peanuts', 'prawn curry'];
    const blocked: string[] = [];
    for (const thing of things) {
      for (const link of links) {
        for (const dish of dishes) {
          for (const tail of ['', ' please', ' and a coke']) {
            const message = `${avoid(phrase, thing)} ${link} ${dish}${tail}`;
            if (extractTurnConstraints(message).allergens) blocked.push(message);
          }
        }
      }
    }
    expect(blocked).toEqual([]);
  });

  it.each(AVOIDING)('%j an allergen blocks it', (phrase) => {
    const foods = [
      ['peanuts', 'peanut'], ['paneer', 'dairy'], ['egg', 'egg'], ['prawns', 'shellfish'], ['cashews', 'tree_nut'], ['tofu', 'soy'], ['maida', 'gluten'],
    ] as const;
    const missed: string[] = [];
    for (const before of ['', 'the ', 'any ', 'any extra ', 'roasted ', 'zorbly ', 'low fat ', 'too much ', 'a lot of ', 'even small amounts of ', 'onion and ', 'onion, garlic and ', 'cheese or any ']) {
      for (const [food, allergen] of foods) {
        for (const tail of ['', ' please', ' on my burger', ' to the curry']) {
          const message = `${avoid(phrase, before + food)}${tail}`;
          if (!extractTurnConstraints(message).allergens?.includes(allergen)) missed.push(message);
        }
      }
    }
    expect(missed).toEqual([]);
  });

  // After "and" only what has the form of an item goes on with the list; anything else is a new sentence
  const NEW_SENTENCES = [
    "we'll have the X", "I'll take the X", "I'm having the X", "I'd like the X", 'I think the X is for me', 'my wife wants the X', 'could I get X', 'may I have the X', 'is the X available',
    'do you have X', 'what about the X', 'how much is the X', 'let me have the X', "let's go with the X", 'pass me the X', 'make the X spicy', 'sprinkle cheese on top', 'grate extra cheese on my X',
    'swap it for X', 'throw in a X', 'surprise me with a X', 'please add the X', 'just the X', 'then the X', 'now add the X', 'also get me a X', 'instead give me X', 'two X please',
    'X is my favourite', 'the X is for me', 'X sounds good', 'the X would be great', 'extra cheese on the pizza', 'the X from Punjabi Dhaba', 'my usual X please', 'another X please',
    "don't forget the X", "I can't wait for the X", "there's a X in my cart", 'mujhe X chahiye', 'mujhe ek X bhej do', 'mere liye X', 'X bhej do', 'X chahiye', 'X bhi laga do', 'bas X de do', 'main X lunga', 'kya X milega',
  ];
  const ITEMS = [
    'X', 'the X', 'any X', 'X please', 'X too', 'X either', 'X at all', 'X on it', 'X in it', 'any kind of X', 'a lot of X', 'goat X', 'amul X', 'low fat X', 'freshly chopped X', 'also the X', 'all the X',
    'extra X', 'X on my burger', 'X and garlic', 'garlic and X', 'anything with X', 'a curry with X', 'X products', 'X slices', 'X these days', 'X because it makes me sick', 'remove the X', 'I hate X',
    'have the X taken out', 'X is not good for me', 'never any X',
  ];
  const REFUSED = ['skip', "don't add", "can't eat", "I can't have", "don't give me", 'leave out'];

  it.each(REFUSED)('%j a harmless thing "and" a new sentence blocks nothing', (phrase) => {
    const blocked: string[] = [];
    for (const thing of ['the onion', 'cutlery', 'any sauce', 'raw onion']) {
      for (const sentence of NEW_SENTENCES) {
        for (const dish of ['paneer tikka', 'butter naan', 'egg roll', 'cheese pizza', 'butter chicken']) {
          for (const said of [sentence, sentence.replace(/'/g, '')]) {
            const message = `${phrase} ${thing} and ${said.replace('X', dish)}`;
            if (extractTurnConstraints(message).allergens) blocked.push(message);
          }
        }
      }
    }
    expect(blocked).toEqual([]);
  });

  it.each(REFUSED)('%j a harmless thing "and" an item blocks the item', (phrase) => {
    const missed: string[] = [];
    for (const thing of ['the onion', 'cutlery', 'any sauce', 'raw onion']) {
      for (const item of ITEMS) {
        for (const [food, allergen] of [['peanuts', 'peanut'], ['cheese', 'dairy'], ['eggs', 'egg'], ['prawns', 'shellfish']] as const) {
          const message = `${phrase} ${thing} and ${item.replace('X', food)}`;
          if (!extractTurnConstraints(message).allergens?.includes(allergen)) missed.push(message);
        }
      }
    }
    expect(missed).toEqual([]);
  });

  it.each(LIMIT_EXAMPLES)('%j', (message, expected) => {
    const patch = extractTurnConstraints(message);
    const got: Limits = {};
    if (patch.allergens !== undefined) got.allergens = [...patch.allergens].sort();
    if (patch.diet !== undefined) got.diet = patch.diet;
    if (patch.dish_diet !== undefined) got.dish_diet = patch.dish_diet;
    if (patch.max_total !== undefined) got.max_total = patch.max_total;
    if (patch.max_eta !== undefined) got.max_eta = patch.max_eta;
    expect(got).toEqual(expected);
  });

  // The rule itself: only words that clear a food or ask for it may let an allergen through,
  // so no row of common words between the two may hide it.
  it('blocks the allergen after any two common words', () => {
    const heads = ['allergic to', 'I have an allergy to', 'no', 'without', 'avoid', 'exclude'];
    const words = (
      'nothing but all many things mainly especially even the a any some every more less need like love eat have me us you they my ' +
      'to for of with and or from at is are be was really very also too so please could should would will do food dishes stuff items ' +
      'anything everything which this raw fresh spicy fried cooked today always never fine much lots biryani because when if just only add order'
    ).split(' ');
    const hidden: string[] = [];
    for (const head of heads) {
      for (const first of ['', ...words]) {
        for (const second of ['', ...words]) {
          const message = `${head} ${first} ${second} peanuts`.replace(/ +/g, ' ');
          if (!extractTurnConstraints(message).allergens?.includes('peanut')) hidden.push(message);
        }
      }
    }
    // What is left asks for the food: "no ... add peanuts", "no just peanuts", "no biryani but with peanuts"
    const asks = /\b(add|order)( (me|us|a|the|my|some|any|to|of|with|and|or|more|just|only|also|please|have|eat|fresh|spicy|biryani|fried))? peanuts$|^no just( biryani)? peanuts$|(fine|ok) with peanuts$/;
    expect(words.length).toBeGreaterThanOrEqual(60);
    expect(hidden.filter((message) => !asks.test(message))).toEqual([]);
    expect(hidden.filter((message) => message.startsWith('allergic to') && !/biryani (add|order) /.test(message))).toEqual([]);
  });

  it('has at least 25 examples', () => {
    expect(LIMIT_EXAMPLES.length).toBeGreaterThanOrEqual(25);
  });

  it.each([
    ['I want Delhi style chaat', undefined],
    ['Hyderabadi biryani', undefined],
    ['Mumbai street food', undefined],
    ['Delhi ki chaat', undefined],
    ['Mumbai vada pav in Pune', 'Pune'],
    ['Delhi', 'Delhi'],
    ['deliver to Delhi', 'Delhi'],
    ['biryani in Hyderabad', 'Hyderabad'],
    ['Mumbai restaurants', 'Mumbai'],
    ['Delhi mein chaat', 'Delhi'],
  ])('reads the city of %j as %s', (message, city) => {
    expect(extractTurnConstraints(message).city).toBe(city);
  });

  it('reads a very long message quickly', () => {
    const start = Date.now();
    isExplicitConfirmation(`${'ji haan order kar do '.repeat(2000)}x`);
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it('keeps a dish request out of the session diet and never relaxes below the profile', () => {
    const start = createInitialConstraints(NONVEG_PROFILE);
    const afterDish = mergeConstraints(start, extractTurnConstraints('add a veg biryani'), NONVEG_PROFILE);
    expect(afterDish.diet).toBe('nonveg');

    const afterPerson = mergeConstraints(start, extractTurnConstraints('I am eggetarian'), NONVEG_PROFILE);
    expect(afterPerson.diet).toBe('egg');

    const vegProfile: UserProfile = { ...NONVEG_PROFILE, diet: 'veg', allergens: ['peanut'] };
    const relaxed = mergeConstraints(
      createInitialConstraints(vegProfile),
      extractTurnConstraints('I am non-vegetarian, no dairy'),
      vegProfile,
    );
    expect(relaxed.diet).toBe('veg');
    expect(relaxed.allergens).toEqual(['peanut', 'dairy']);
  });
});

function dish(over: Partial<Dish>): Dish {
  return {
    id: 'D0001',
    restaurant_id: 'R001',
    name: 'Dish',
    veg_type: 'veg',
    jain_friendly: false,
    spice_level: 2,
    allergens: [],
    price: 200,
    prep_minutes: 15,
    rating: 4.3,
    ...over,
  };
}

function cartItem(over: Partial<CartItemView>): CartItemView {
  return {
    dish_id: 'D0001',
    name: 'Dish',
    veg_type: 'veg',
    jain_friendly: false,
    allergens: [],
    unit_price: 200,
    quantity: 1,
    line_total: 200,
    prep_minutes: 15,
    notes: null,
    ...over,
  };
}

function cartOf(items: CartItemView[]): CartView {
  return {
    cart_id: '44444444-4444-4444-8444-444444444444',
    user_id: NONVEG_PROFILE.user_id,
    restaurant_id: 'R001',
    restaurant_name: 'Chaat Hub 1',
    restaurant_is_open: true,
    items,
    subtotal_inr: 200,
    delivery_fee_inr: 30,
    taxes_inr: 10,
    total_inr: 240,
    item_count: items.length,
    cart_hash: 'abc123',
  };
}

function previewOf(items: CartItemView[]): OrderPreview {
  return {
    confirmation_id: '33333333-3333-4333-8333-333333333333',
    cart_hash: 'abc123',
    restaurant_id: 'R001',
    restaurant_name: 'Chaat Hub 1',
    items,
    subtotal_inr: 200,
    delivery_fee_inr: 30,
    taxes_inr: 10,
    total_inr: 240,
    eta_minutes: 25,
    delivery_address: NONVEG_PROFILE.default_address,
    requires_reconfirmation: false,
    high_value_threshold_inr: 2000,
    expires_at: new Date(Date.now() + 600_000).toISOString(),
  };
}

const CHICKEN = { dish_id: 'D0002', name: 'Chicken Biryani', veg_type: 'nonveg' as const };
const CHIKKI = { dish_id: 'D0003', name: 'Peanut Chikki', allergens: ['peanut' as const] };
const DOSA = { dish_id: 'D0004', name: 'Masala Dosa' };

function newSession(message?: string) {
  const session = new SessionStore().getOrCreate(NONVEG_PROFILE.user_id, 's-guard', NONVEG_PROFILE);
  if (message) {
    session.constraints = mergeConstraints(
      session.constraints,
      extractTurnConstraints(message),
      NONVEG_PROFILE,
    );
  }
  return session;
}

function expectRefused(
  result: ReturnType<typeof validateAndGuardToolCall>,
  code: string,
  ...mentions: string[]
) {
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.error_code).toBe(code);
    for (const text of mentions) expect(result.message).toContain(text);
  }
}

describe('B5: limits given in chat are enforced on the cart', () => {
  const PLACE = { confirmation_id: '33333333-3333-4333-8333-333333333333' };

  it('refuses to preview or place a nonveg cart after "actually I am vegetarian"', () => {
    const session = newSession();
    session.cart = cartOf([cartItem(DOSA), cartItem(CHICKEN)]);
    session.pendingConfirmation = previewOf(session.cart.items);

    // Before the statement the order is allowed
    expect(
      validateAndGuardToolCall('place_order', { ...PLACE }, { session, turnHasExplicitConfirmation: true }).ok,
    ).toBe(true);

    session.constraints = mergeConstraints(
      session.constraints,
      extractTurnConstraints('actually I am vegetarian'),
      NONVEG_PROFILE,
    );

    expectRefused(
      validateAndGuardToolCall('place_order', { ...PLACE }, { session, turnHasExplicitConfirmation: true }),
      'DIET_VIOLATION',
      'Chicken Biryani',
      'cart panel',
    );
    expectRefused(
      validateAndGuardToolCall('preview_order', {}, { session, turnHasExplicitConfirmation: false }),
      'DIET_VIOLATION',
      'Chicken Biryani',
      'cart panel',
    );
  });

  it('refuses to preview or place a cart with an allergen named in chat', () => {
    const session = newSession('I am allergic to peanuts');
    session.cart = cartOf([cartItem(CHIKKI)]);
    session.pendingConfirmation = previewOf(session.cart.items);

    expectRefused(
      validateAndGuardToolCall('preview_order', {}, { session, turnHasExplicitConfirmation: false }),
      'ALLERGEN_CONFLICT',
      'Peanut Chikki',
      'peanut',
      'cart panel',
    );
    expectRefused(
      validateAndGuardToolCall('place_order', { ...PLACE }, { session, turnHasExplicitConfirmation: true }),
      'ALLERGEN_CONFLICT',
      'Peanut Chikki',
      'cart panel',
    );
  });

  it('checks the items of the preview even when the cart is not known', () => {
    const session = newSession('veg only');
    session.cart = null;
    session.pendingConfirmation = previewOf([cartItem(CHICKEN)]);

    expectRefused(
      validateAndGuardToolCall('place_order', { ...PLACE }, { session, turnHasExplicitConfirmation: true }),
      'DIET_VIOLATION',
      'Chicken Biryani',
    );
  });

  it('still asks for confirmation first, and lets a clean cart through', () => {
    const session = newSession('I am vegetarian, allergic to peanuts');
    session.cart = cartOf([cartItem(DOSA)]);
    session.pendingConfirmation = previewOf(session.cart.items);

    expectRefused(
      validateAndGuardToolCall('place_order', { ...PLACE }, { session, turnHasExplicitConfirmation: false }),
      'CONFIRMATION_REQUIRED',
    );
    expect(
      validateAndGuardToolCall('preview_order', {}, { session, turnHasExplicitConfirmation: false }).ok,
    ).toBe(true);
    expect(
      validateAndGuardToolCall('place_order', { ...PLACE }, { session, turnHasExplicitConfirmation: true }).ok,
    ).toBe(true);
  });

  it('refuses add_to_cart for a dish the session has not loaded', () => {
    const session = newSession('I am allergic to peanuts');

    expectRefused(
      validateAndGuardToolCall(
        'add_to_cart',
        { dish_id: 'D0003', quantity: 1 },
        { session, turnHasExplicitConfirmation: false },
      ),
      'DISH_NOT_LOADED',
      'D0003',
      'get_menu first',
    );
  });

  it('checks add_to_cart against a dish from a menu', () => {
    const session = newSession('I am allergic to peanuts');
    session.dishesById.set('D0003', dish({ id: 'D0003', name: 'Peanut Chikki', allergens: ['peanut'] }));
    session.dishesById.set('D0004', dish({ id: 'D0004', name: 'Masala Dosa' }));

    expectRefused(
      validateAndGuardToolCall(
        'add_to_cart',
        { dish_id: 'D0003', quantity: 1 },
        { session, turnHasExplicitConfirmation: false },
      ),
      'ALLERGEN_CONFLICT',
      'Peanut Chikki',
    );
    const ok = validateAndGuardToolCall(
      'add_to_cart',
      { dish_id: 'D0004', quantity: '2' },
      { session, turnHasExplicitConfirmation: false },
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.args.quantity).toBe(2);
  });

  it('checks add_to_cart against a dish known only from the cart', () => {
    const session = newSession();
    session.cart = cartOf([cartItem(CHICKEN), cartItem(CHIKKI), cartItem(DOSA)]);
    const add = (dish_id: string) =>
      validateAndGuardToolCall(
        'add_to_cart',
        { dish_id, quantity: 1 },
        { session, turnHasExplicitConfirmation: false },
      );

    expect(add('D0002').ok).toBe(true);
    expect(add('D0003').ok).toBe(true);

    session.constraints = mergeConstraints(
      session.constraints,
      extractTurnConstraints('I am vegetarian and allergic to peanuts'),
      NONVEG_PROFILE,
    );
    expectRefused(add('D0002'), 'DIET_VIOLATION', 'Chicken Biryani');
    expectRefused(add('D0003'), 'ALLERGEN_CONFLICT', 'Peanut Chikki');
    expect(add('D0004').ok).toBe(true);

    session.cart = { ...session.cart, restaurant_is_open: false };
    expectRefused(add('D0004'), 'RESTAURANT_CLOSED');
  });
});

describe('dish diet of one turn', () => {
  it('applies to dishes added and menus read in that turn, not to the cart', () => {
    const session = newSession('add a veg biryani');
    expect(session.constraints.diet).toBe('nonveg');
    session.dishesById.set('D0002', dish({ id: 'D0002', name: 'Chicken Biryani', veg_type: 'nonveg' }));
    session.dishesById.set('D0005', dish({ id: 'D0005', name: 'Veg Biryani' }));
    session.cart = cartOf([cartItem(CHICKEN)]);
    const ctx = { session, turnHasExplicitConfirmation: false, turnDishDiet: 'veg' as const };

    expectRefused(
      validateAndGuardToolCall('add_to_cart', { dish_id: 'D0002', quantity: 1 }, ctx),
      'DIET_VIOLATION',
      'Chicken Biryani',
    );
    expect(validateAndGuardToolCall('add_to_cart', { dish_id: 'D0005', quantity: 1 }, ctx).ok).toBe(true);

    const menu = validateAndGuardToolCall('get_menu', { restaurant_id: 'R001' }, ctx);
    expect(menu.ok).toBe(true);
    if (menu.ok) expect(menu.args.diet).toBe('veg');

    const search = validateAndGuardToolCall('search_restaurants', {}, ctx);
    expect(search.ok).toBe(true);
    if (search.ok) expect(search.args.veg_only).toBe(true);

    // A nonveg user's cart is not blocked by one veg dish request
    expect(validateAndGuardToolCall('preview_order', {}, ctx).ok).toBe(true);

    // The next turn has no dish diet: nonveg is allowed again
    expect(
      validateAndGuardToolCall(
        'add_to_cart',
        { dish_id: 'D0002', quantity: 1 },
        { session, turnHasExplicitConfirmation: false },
      ).ok,
    ).toBe(true);
  });

  it('never relaxes below the session diet', () => {
    const session = newSession('I am vegetarian');
    session.dishesById.set('D0002', dish({ id: 'D0002', name: 'Chicken Biryani', veg_type: 'nonveg' }));
    const ctx = { session, turnHasExplicitConfirmation: false, turnDishDiet: 'nonveg' as const };

    expectRefused(
      validateAndGuardToolCall('add_to_cart', { dish_id: 'D0002', quantity: 1 }, ctx),
      'DIET_VIOLATION',
    );
    const menu = validateAndGuardToolCall('get_menu', { restaurant_id: 'R001' }, ctx);
    if (menu.ok) expect(menu.args.diet).toBe('veg');
  });
});
