import { useEffect, useState } from "react";

export interface PantryStapleOption {
  name: string;
  group: "Aromatics & Oils" | "Spices & Seasonings" | "Dry & Baking";
}

export const PERMANENT_PANTRY_CATALOG: PantryStapleOption[] = [
  { name: "Onion", group: "Aromatics & Oils" },
  { name: "Garlic", group: "Aromatics & Oils" },
  { name: "Ginger", group: "Aromatics & Oils" },
  { name: "Cooking Oil", group: "Aromatics & Oils" },
  { name: "Butter", group: "Aromatics & Oils" },
  { name: "Ghee", group: "Aromatics & Oils" },
  { name: "Soy Sauce", group: "Spices & Seasonings" },
  { name: "Cumin", group: "Spices & Seasonings" },
  { name: "Turmeric", group: "Spices & Seasonings" },
  { name: "Chili Powder", group: "Spices & Seasonings" },
  { name: "Black Pepper", group: "Spices & Seasonings" },
  { name: "Garam Masala", group: "Spices & Seasonings" },
  { name: "Vinegar", group: "Spices & Seasonings" },
  { name: "Salt", group: "Dry & Baking" },
  { name: "Sugar", group: "Dry & Baking" },
  { name: "Rice", group: "Dry & Baking" },
  { name: "Flour", group: "Dry & Baking" },
  { name: "Honey", group: "Dry & Baking" },
];

export const DEFAULT_PERMANENT_STAPLES: string[] = [
  "Onion",
  "Garlic",
  "Ginger",
  "Cooking Oil",
  "Butter",
  "Soy Sauce",
  "Cumin",
  "Turmeric",
  "Chili Powder",
  "Salt",
  "Sugar",
  "Rice",
  "Flour",
];

// Regional and culinary synonym groups (all lowercase normalized strings)
export const INGREDIENT_SYNONYM_GROUPS: string[][] = [
  ["cilantro", "coriander", "coriander leaves", "fresh coriander", "dhaniya"],
  ["bell pepper", "capsicum", "sweet pepper", "shimla mirch"],
  ["scallion", "scallions", "spring onion", "spring onions", "green onion", "green onions"],
  ["paneer", "cottage cheese", "indian cottage cheese"],
  ["all-purpose flour", "all purpose flour", "maida", "plain flour", "ap flour", "flour"],
  ["whole wheat flour", "atta", "chapati flour"],
  ["chickpeas", "garbanzo beans", "chole", "kabuli chana"],
  ["eggplant", "aubergine", "brinjal", "baingan"],
  ["zucchini", "courgette"],
  ["spinach", "palak"],
  ["yogurt", "curd", "dahi", "plain yogurt", "greek yogurt"],
  ["ghee", "clarified butter"],
  [
    "cooking oil",
    "vegetable oil",
    "neutral oil",
    "canola oil",
    "sunflower oil",
    "olive oil",
    "sesame oil",
    "oil",
  ],
  ["chili powder", "chilli powder", "red chili powder", "cayenne pepper", "lal mirch", "paprika"],
  ["turmeric", "turmeric powder", "haldi"],
  ["cumin", "cumin seeds", "ground cumin", "jeera"],
  ["garam masala", "indian spice blend"],
  ["heavy cream", "whipping cream", "double cream", "fresh cream", "malai"],
  ["cornstarch", "cornflour", "corn starch"],
  ["shrimp", "prawn", "prawns"],
  ["ground beef", "beef mince", "minced beef"],
  ["ground chicken", "chicken mince", "minced chicken"],
  ["ginger", "fresh ginger", "ginger paste", "adrak"],
  ["garlic", "garlic cloves", "minced garlic", "lahsun"],
  ["onion", "red onion", "yellow onion", "white onion", "pyaz"],
  ["rice", "basmati rice", "jasmine rice", "white rice"],
  ["sugar", "white sugar", "granulated sugar", "brown sugar", "caster sugar", "cane sugar"],
  ["salt", "sea salt", "kosher salt", "table salt", "black salt"],
  ["soy sauce", "light soy sauce", "dark soy sauce", "tamari"],
  ["green chili", "green chilli", "hari mirch", "serrano", "jalapeno"],
  ["mint", "mint leaves", "pudina"],
  ["curry leaves", "kadi patta"],
  ["fenugreek", "kasuri methi", "methi"],
  ["mustard seeds", "rai", "sarson"],
  ["asafoetida", "hing"],
  ["clarified butter", "butter", "unsalted butter", "salted butter"],
];

export function normalizeAliasToken(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/-/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.endsWith("oes") && cleaned.length > 4) return cleaned.slice(0, -2);
  if (cleaned.endsWith("ies") && cleaned.length > 4) return `${cleaned.slice(0, -3)}y`;
  if (cleaned.endsWith("s") && !cleaned.endsWith("ss") && cleaned.length > 3) {
    return cleaned.slice(0, -1);
  }
  return cleaned;
}

const GROUP_BY_NORMALIZED = new Map<string, Set<string>>();
for (const group of INGREDIENT_SYNONYM_GROUPS) {
  const expandedSet = new Set<string>();
  for (const term of group) {
    expandedSet.add(term.toLowerCase());
    expandedSet.add(normalizeAliasToken(term));
  }
  for (const term of expandedSet) {
    const existing = GROUP_BY_NORMALIZED.get(term);
    if (existing) {
      for (const item of expandedSet) existing.add(item);
    } else {
      GROUP_BY_NORMALIZED.set(term, new Set(expandedSet));
    }
  }
}

export function getIngredientAliases(rawTerm: string): string[] {
  const lower = rawTerm.toLowerCase().trim();
  const norm = normalizeAliasToken(rawTerm);
  const out = new Set<string>();
  if (lower) out.add(lower);
  if (norm) out.add(norm);

  const direct = GROUP_BY_NORMALIZED.get(lower) ?? GROUP_BY_NORMALIZED.get(norm);
  if (direct) {
    for (const alias of direct) out.add(alias);
  }

  // Also check if a multi-word synonym phrase appears inside the raw term
  for (const [key, groupSet] of GROUP_BY_NORMALIZED.entries()) {
    if (key.length >= 4 && (lower.includes(key) || norm.includes(key))) {
      for (const alias of groupSet) out.add(alias);
    }
  }

  return Array.from(out);
}

export function doIngredientsMatchWithAliases(
  ingredientTextA: string,
  ingredientTextB: string,
): boolean {
  const normA = normalizeAliasToken(ingredientTextA);
  const normB = normalizeAliasToken(ingredientTextB);
  if (!normA || !normB) return false;
  if (normA === normB || normA.includes(normB) || normB.includes(normA)) {
    return true;
  }

  const aliasesA = getIngredientAliases(ingredientTextA);
  const aliasesB = getIngredientAliases(ingredientTextB);
  const setB = new Set(aliasesB);

  return aliasesA.some((alias) => {
    if (setB.has(alias)) return true;
    return alias.length >= 4 && (normB.includes(alias) || aliasesB.some((b) => b.includes(alias)));
  });
}

export function expandTextWithRegionalSynonyms(rawText: string): string {
  const lower = rawText.toLowerCase();
  const additions = new Set<string>();
  for (const [key, groupSet] of GROUP_BY_NORMALIZED.entries()) {
    if (key.length >= 3 && lower.includes(key)) {
      for (const alias of groupSet) additions.add(alias);
    }
  }
  if (additions.size === 0) return lower;
  return `${lower} ${Array.from(additions).join(" ")}`;
}

// ============================================================================
// PERMANENT PANTRY STAPLES STORAGE & HOOK
// ============================================================================

const PANTRY_STAPLES_KEY = "syncchef_permanent_pantry_v1";
const HIDE_STAPLES_GROCERY_KEY = "syncchef_hide_staples_grocery_v1";
const PANTRY_CHANGE_EVENT = "syncchef:permanent-pantry-updated";

export function readPermanentStaples(): string[] {
  if (typeof window === "undefined") return DEFAULT_PERMANENT_STAPLES;
  try {
    const raw = window.localStorage.getItem(PANTRY_STAPLES_KEY);
    if (raw === null) return DEFAULT_PERMANENT_STAPLES;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : DEFAULT_PERMANENT_STAPLES;
  } catch {
    return DEFAULT_PERMANENT_STAPLES;
  }
}

export function writePermanentStaples(staples: string[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PANTRY_STAPLES_KEY, JSON.stringify(staples));
    window.dispatchEvent(new CustomEvent(PANTRY_CHANGE_EVENT));
  } catch {
    // ignore storage errors
  }
}

export function isIngredientInPermanentPantry(
  canonicalName: string,
  displayText = "",
  staples?: string[],
): boolean {
  const activeStaples = staples ?? readPermanentStaples();
  if (activeStaples.length === 0) return false;
  return activeStaples.some(
    (staple) =>
      doIngredientsMatchWithAliases(canonicalName, staple) ||
      (displayText ? doIngredientsMatchWithAliases(displayText, staple) : false),
  );
}

export function readHideStaplesInGrocery(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage.getItem(HIDE_STAPLES_GROCERY_KEY);
    if (raw === null) return true;
    return raw !== "false";
  } catch {
    return true;
  }
}

export function writeHideStaplesInGrocery(hide: boolean) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(HIDE_STAPLES_GROCERY_KEY, hide ? "true" : "false");
    window.dispatchEvent(new CustomEvent(PANTRY_CHANGE_EVENT));
  } catch {
    // ignore storage errors
  }
}

export function usePermanentPantry() {
  const [staples, setStaples] = useState<string[]>(() => readPermanentStaples());
  const [hideInGrocery, setHideInGrocery] = useState<boolean>(() => readHideStaplesInGrocery());

  useEffect(() => {
    const sync = () => {
      setStaples(readPermanentStaples());
      setHideInGrocery(readHideStaplesInGrocery());
    };
    sync();
    window.addEventListener(PANTRY_CHANGE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(PANTRY_CHANGE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  function toggleStaple(name: string) {
    const trimmed = name.trim();
    if (!trimmed) return;
    const lower = trimmed.toLowerCase();
    const current = readPermanentStaples();
    const exists = current.some((s) => s.toLowerCase() === lower);
    const next = exists ? current.filter((s) => s.toLowerCase() !== lower) : [...current, trimmed];
    writePermanentStaples(next);
  }

  function addCustomStaple(name: string) {
    const trimmed = name.trim();
    if (!trimmed) return;
    const current = readPermanentStaples();
    if (current.some((s) => s.toLowerCase() === trimmed.toLowerCase())) return;
    writePermanentStaples([...current, trimmed]);
  }

  function setDefaults() {
    writePermanentStaples([...DEFAULT_PERMANENT_STAPLES]);
  }

  function clearAll() {
    writePermanentStaples([]);
  }

  function setHideStaplesInGrocery(hide: boolean) {
    writeHideStaplesInGrocery(hide);
  }

  return {
    staples,
    hideInGrocery,
    toggleStaple,
    addCustomStaple,
    setDefaults,
    clearAll,
    setHideStaplesInGrocery,
  };
}
