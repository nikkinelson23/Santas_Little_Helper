import type { PreferenceCategory } from "./domain";

const CATEGORY_WORDS: [PreferenceCategory, RegExp][] = [
  ["coffee_drinks", /\b(coffee|latte|espresso|cappuccino|mocha|macchiato|americano|cold brew|tea|chai|matcha|frappuccino|smoothie|soda|drinks?)\b/i],
  ["snacks_desserts", /\b(cookies?|muffins?|chocolates?|cakes?|cupcakes?|donuts?|doughnuts?|pastr(?:y|ies)|candy|candies|brownies?|pie|ice cream|snacks?|croissants?|bagels?|cinnamon rolls?)\b/i],
  ["flowers", /\b(flowers?|roses?|tulips?|lil(?:y|ies)|orchids?|peonies|sunflowers?|daisies)\b/i],
  ["colors", /\b(colou?rs?)\b/i],
  ["restaurants", /\b(restaurants?|cafe|bistro|diner|grill|pizzeria)\b/i],
  ["foods", /\b(pizza|sushi|tacos?|pasta|bbq|barbecue|salad|sandwich(?:es)?|burgers?|thai|mexican|italian|indian|food)\b/i],
  ["sports_teams", /\b(team|cubs|sox|bears|bulls|packers|yankees|dodgers|lakers|warriors)\b/i],
  ["hobbies", /\b(golf|hiking|running|yoga|reading|gardening|fishing|cooking|baking|painting|travel(?:ing)?|music|concerts?|pickleball|tennis)\b/i],
  ["family_pets", /\b(dogs?|cats?|puppy|kitten|pets?)\b/i],
];

/** Best-guess category from the words of a value, or null. */
export function categoryForWords(v: string): PreferenceCategory | null {
  return CATEGORY_WORDS.find(([, re]) => re.test(v))?.[0] ?? null;
}
