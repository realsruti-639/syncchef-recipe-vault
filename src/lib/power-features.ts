import {
  getRecipeCreatorName,
  getResolvedRecipeMeta,
  normalizeSmartTags,
  stripRecipeMeta,
  type RecipeCompanionMeta,
} from "./companion-meta";
import type { Ingredient, Recipe } from "./recipes";
export { isCompletedVaultRecipe, isIncompleteOrFailedRecipe } from "./recipes";
import { areSocialUrlsEquivalent } from "./import-parsers";
import { doIngredientsMatchWithAliases } from "./pantry-staples";
import { readCustomCookbooks } from "./cookbooks";

// ============================================================================
// 1. "WHAT'S IN MY FRIDGE?" PANTRY MATCHER (WITH STAPLES & REGIONAL ALIASES)
// ============================================================================

export const FRIDGE_STAPLES = [
  "Chicken",
  "Eggs",
  "Paneer",
  "Garlic",
  "Onion",
  "Soy Sauce",
  "Pasta",
  "Rice",
  "Tomatoes",
] as const;

import type { NutritionEstimate } from "./companion-meta";

export interface PantryMatchResult {
  recipe: Recipe;
  matchPercent: number;
  matchedCount: number;
  stapleMatchedCount: number;
  urgentMatchCount: number;
  matchedUrgentItems: string[];
  totalIngredients: number;
  matchedIngredients: string[];
  missingIngredients: string[];
}

function ingredientMatchesOwnedList(
  canonicalName: string,
  displayText: string,
  ownedItems: string[],
): boolean {
  return ownedItems.some(
    (owned) =>
      doIngredientsMatchWithAliases(canonicalName, owned) ||
      doIngredientsMatchWithAliases(displayText, owned),
  );
}

export function scoreRecipesByPantry(
  recipes: Recipe[],
  pantryItems: string[],
  permanentStaples: string[] = [],
  urgentItems: string[] = [],
): PantryMatchResult[] {
  const urgentOwned = Array.from(
    new Set(urgentItems.map((s) => s.trim()).filter((s) => s.length > 1)),
  );
  const fridgeOwned = Array.from(
    new Set([...pantryItems, ...urgentOwned].map((s) => s.trim()).filter((s) => s.length > 1)),
  );
  const staplesOwned = Array.from(
    new Set(permanentStaples.map((s) => s.trim()).filter((s) => s.length > 1)),
  );

  const scored = recipes.map((recipe) => {
    const ings = recipe.recipe_ingredients ?? [];
    if (ings.length === 0) {
      return {
        recipe,
        matchPercent: 0,
        matchedCount: 0,
        stapleMatchedCount: 0,
        urgentMatchCount: 0,
        matchedUrgentItems: [],
        totalIngredients: 0,
        matchedIngredients: [],
        missingIngredients: [],
      };
    }

    const matchedIngredients: string[] = [];
    const missingIngredients: string[] = [];
    const matchedUrgentSet = new Set<string>();
    let stapleMatchedCount = 0;

    for (const ing of ings) {
      const inFridge = ingredientMatchesOwnedList(
        ing.canonical_name,
        ing.display_text,
        fridgeOwned,
      );
      const inStaples =
        !inFridge && ingredientMatchesOwnedList(ing.canonical_name, ing.display_text, staplesOwned);

      for (const u of urgentOwned) {
        if (
          doIngredientsMatchWithAliases(ing.canonical_name, u) ||
          doIngredientsMatchWithAliases(ing.display_text, u)
        ) {
          matchedUrgentSet.add(u);
        }
      }

      if (inFridge || inStaples) {
        matchedIngredients.push(ing.canonical_name);
        if (inStaples) stapleMatchedCount++;
      } else {
        missingIngredients.push(ing.canonical_name);
      }
    }

    const matchPercent = Math.round((matchedIngredients.length / ings.length) * 100);
    const matchedUrgentItems = Array.from(matchedUrgentSet);
    return {
      recipe,
      matchPercent,
      matchedCount: matchedIngredients.length,
      stapleMatchedCount,
      urgentMatchCount: matchedUrgentItems.length,
      matchedUrgentItems,
      totalIngredients: ings.length,
      matchedIngredients,
      missingIngredients,
    };
  });

  return scored.sort((a, b) => {
    const aHasUrgent = a.urgentMatchCount > 0 ? 1 : 0;
    const bHasUrgent = b.urgentMatchCount > 0 ? 1 : 0;
    if (bHasUrgent !== aHasUrgent) return bHasUrgent - aHasUrgent;

    if (aHasUrgent && bHasUrgent) {
      if (b.urgentMatchCount !== a.urgentMatchCount) {
        return b.urgentMatchCount - a.urgentMatchCount;
      }
      const prepDiff = (a.recipe.prep_time_minutes ?? 999) - (b.recipe.prep_time_minutes ?? 999);
      if (prepDiff !== 0) return prepDiff;
      if (b.matchPercent !== a.matchPercent) return b.matchPercent - a.matchPercent;
    }

    if (b.matchPercent !== a.matchPercent) return b.matchPercent - a.matchPercent;
    if (b.matchedCount !== a.matchedCount) return b.matchedCount - a.matchedCount;
    return (a.recipe.prep_time_minutes ?? 999) - (b.recipe.prep_time_minutes ?? 999);
  });
}

// ============================================================================
// 2. AUTO-COLLECTIONS & DUPLICATE DETECTION
// ============================================================================

export type CollectionGroupType = "speed" | "cuisine" | "ingredient";

export interface AutoCollectionFolder {
  id: string;
  title: string;
  group: CollectionGroupType;
  groupLabel: string;
  recipes: Recipe[];
}

const PROTEIN_AND_BASE_LABELS: Array<{ label: string; keywords: string[] }> = [
  { label: "Chicken", keywords: ["chicken"] },
  { label: "Paneer", keywords: ["paneer"] },
  { label: "Eggs", keywords: ["egg", "eggs", "egg yolk"] },
  { label: "Tofu", keywords: ["tofu"] },
  { label: "Beef & Steak", keywords: ["beef", "steak", "ground beef"] },
  { label: "Pork", keywords: ["pork", "bacon", "sausage"] },
  { label: "Seafood & Salmon", keywords: ["salmon", "shrimp", "fish", "tuna", "prawn"] },
  {
    label: "Noodles & Pasta",
    keywords: ["noodle", "noodles", "pasta", "spaghetti", "ramen", "udon"],
  },
  { label: "Rice & Grains", keywords: ["rice", "quinoa", "couscous"] },
];

export function buildAutoCollections(recipes: Recipe[]): AutoCollectionFolder[] {
  const folders: AutoCollectionFolder[] = [];

  // 1. Speed folder: Quick Meals (< 20 mins)
  const quickMeals = recipes.filter((r) => r.prep_time_minutes != null && r.prep_time_minutes < 20);
  if (quickMeals.length > 0) {
    folders.push({
      id: "speed:quick-meals",
      title: "Quick Meals (< 20 mins)",
      group: "speed",
      groupLabel: "Speed",
      recipes: quickMeals,
    });
  }

  // 2. Cuisine folders
  const byCuisine = new Map<string, Recipe[]>();
  for (const r of recipes) {
    for (const c of r.cuisine) {
      const label = c.trim();
      if (!label) continue;
      const list = byCuisine.get(label) ?? [];
      if (!list.some((existing) => existing.id === r.id)) {
        list.push(r);
      }
      byCuisine.set(label, list);
    }
  }
  const sortedCuisines = Array.from(byCuisine.entries()).sort(
    (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]),
  );
  for (const [cuisine, list] of sortedCuisines) {
    folders.push({
      id: `cuisine:${cuisine.toLowerCase()}`,
      title: cuisine,
      group: "cuisine",
      groupLabel: "Cuisine",
      recipes: list,
    });
  }

  // 3. Main Protein / Ingredient folders
  const byMain = new Map<string, Recipe[]>();
  for (const r of recipes) {
    const ingTexts = r.recipe_ingredients.map((i) => i.canonical_name.toLowerCase());
    let matchedAnyMain = false;

    for (const bucket of PROTEIN_AND_BASE_LABELS) {
      const hasBucket = ingTexts.some((name) =>
        bucket.keywords.some((kw) => name === kw || name.includes(kw)),
      );
      if (hasBucket) {
        const list = byMain.get(bucket.label) ?? [];
        if (!list.some((existing) => existing.id === r.id)) {
          list.push(r);
        }
        byMain.set(bucket.label, list);
        matchedAnyMain = true;
      }
    }

    // Fallback to explicit Protein category if not covered by common buckets
    if (!matchedAnyMain) {
      const proteinIng = r.recipe_ingredients.find((i) => i.category?.toLowerCase() === "protein");
      if (proteinIng) {
        const label =
          proteinIng.canonical_name.charAt(0).toUpperCase() + proteinIng.canonical_name.slice(1);
        const list = byMain.get(label) ?? [];
        if (!list.some((existing) => existing.id === r.id)) {
          list.push(r);
        }
        byMain.set(label, list);
      }
    }
  }

  const sortedMains = Array.from(byMain.entries()).sort(
    (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]),
  );
  for (const [label, list] of sortedMains) {
    folders.push({
      id: `ingredient:${label.toLowerCase()}`,
      title: label,
      group: "ingredient",
      groupLabel: "Main Ingredient",
      recipes: list,
    });
  }

  return folders;
}

const TITLE_FILLER_WORDS = new Set([
  "the",
  "a",
  "an",
  "and",
  "with",
  "easy",
  "best",
  "quick",
  "simple",
  "viral",
  "homemade",
  "authentic",
  "recipe",
  "style",
]);

export function normalizeRecipeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1 && !TITLE_FILLER_WORDS.has(w))
    .join(" ")
    .trim();
}

export function areTitlesNearIdentical(titleA: string, titleB: string): boolean {
  const normA = normalizeRecipeTitle(titleA);
  const normB = normalizeRecipeTitle(titleB);
  if (!normA || !normB) return false;
  if (normA === normB) return true;

  const wordsA = new Set(normA.split(" "));
  const wordsB = new Set(normB.split(" "));
  let intersection = 0;
  for (const w of wordsA) {
    if (wordsB.has(w)) intersection++;
  }
  const union = new Set([...wordsA, ...wordsB]).size;
  const jaccard = union > 0 ? intersection / union : 0;
  const minRatio =
    Math.min(wordsA.size, wordsB.size) > 0 ? intersection / Math.min(wordsA.size, wordsB.size) : 0;

  return jaccard >= 0.72 || (minRatio >= 0.9 && intersection >= 2);
}

export interface DuplicateMatch {
  recipe: Recipe;
  reason: "url" | "title";
}

export function findDuplicateRecipe(
  recipes: Recipe[],
  candidate: { url?: string | undefined; title?: string | undefined },
): DuplicateMatch | null {
  if (candidate.url) {
    const candidateUrl = candidate.url;
    const byUrl = recipes.find((r) => areSocialUrlsEquivalent(r.source_url, candidateUrl));
    if (byUrl) return { recipe: byUrl, reason: "url" };
  }
  if (candidate.title && candidate.title.trim().length > 3) {
    const byTitle = recipes.find((r) => areTitlesNearIdentical(r.title, candidate.title ?? ""));
    if (byTitle) return { recipe: byTitle, reason: "title" };
  }
  return null;
}

// ============================================================================
// 3. LIVE SERVING SCALER & COOKING TIMERS
// ============================================================================

const UNICODE_FRACTIONS: Record<string, string> = {
  "¼": "1/4",
  "½": "1/2",
  "¾": "3/4",
  "⅓": "1/3",
  "⅔": "2/3",
  "⅛": "1/8",
  "⅜": "3/8",
  "⅝": "5/8",
  "⅞": "7/8",
};

function parseQuantityToken(raw: string): number | null {
  const s = raw.trim();
  const mixed = s.match(/^(\d+)\s+(\d+)\/(\d+)$/);
  if (mixed) {
    const whole = Number(mixed[1]);
    const num = Number(mixed[2]);
    const den = Number(mixed[3]);
    return den ? whole + num / den : null;
  }
  const frac = s.match(/^(\d+)\/(\d+)$/);
  if (frac) {
    const num = Number(frac[1]);
    const den = Number(frac[2]);
    return den ? num / den : null;
  }
  const num = Number(s);
  return Number.isFinite(num) ? num : null;
}

function formatScaledQuantity(value: number): string {
  if (value <= 0) return "0";
  const rounded = Math.round(value * 100) / 100;
  if (Math.abs(rounded - Math.round(rounded)) < 0.02) {
    return String(Math.round(rounded));
  }

  const whole = Math.floor(rounded);
  const rem = rounded - whole;
  const fractions: Array<[number, string]> = [
    [0.25, "1/4"],
    [0.33, "1/3"],
    [0.5, "1/2"],
    [0.67, "2/3"],
    [0.75, "3/4"],
  ];

  for (const [target, label] of fractions) {
    if (Math.abs(rem - target) < 0.04) {
      return whole > 0 ? `${whole} ${label}` : label;
    }
  }

  return Number(rounded.toFixed(1)).toString();
}

export function scaleIngredientText(displayText: string, multiplier: number): string {
  if (!Number.isFinite(multiplier) || multiplier === 1) return displayText;

  let normalized = displayText;
  for (const [uni, ascii] of Object.entries(UNICODE_FRACTIONS)) {
    normalized = normalized.replaceAll(uni, ` ${ascii}`);
  }
  normalized = normalized.replace(/\s+/g, " ").trim();

  // Handle quantity range at start e.g. "2-3 cloves garlic" or "1–2 tbsp oil"
  const rangeMatch = normalized.match(
    /^(\d+(?:\s+\d+\/\d+|\/\d+|\.\d+)?)\s*([-–to]+)\s*(\d+(?:\s+\d+\/\d+|\/\d+|\.\d+)?)(\s*.*)$/i,
  );
  if (rangeMatch && rangeMatch[1] && rangeMatch[3]) {
    const low = parseQuantityToken(rangeMatch[1]);
    const high = parseQuantityToken(rangeMatch[3]);
    if (low !== null && high !== null) {
      const sep = rangeMatch[2] ?? "–";
      const rest = rangeMatch[4] ?? "";
      return `${formatScaledQuantity(low * multiplier)}${sep}${formatScaledQuantity(high * multiplier)}${rest}`;
    }
  }

  // Handle single leading quantity (including attached unit like "500g" or "200ml" or spaced "2 tbsp")
  const singleMatch = normalized.match(/^(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?)(.*)$/);
  if (!singleMatch || !singleMatch[1]) return displayText;

  const qty = parseQuantityToken(singleMatch[1]);
  if (qty === null) return displayText;

  const scaled = formatScaledQuantity(qty * multiplier);
  const rest = singleMatch[2] ?? "";
  return `${scaled}${rest}`;
}

export interface StepSegment {
  type: "text" | "time";
  text: string;
  seconds?: number;
}

const TIME_MENTION_REGEX =
  /\b(\d+(?:\.\d+)?(?:\s*[-–to]+\s*\d+(?:\.\d+)?)?)\s*(hours?|hrs?|hr|minutes?|mins?|min|seconds?|secs?|sec)\b/gi;

function unitToMultiplierSeconds(unitRaw: string): number {
  const u = unitRaw.toLowerCase();
  if (u.startsWith("h")) return 3600;
  if (u.startsWith("m")) return 60;
  return 1;
}

export function parseStepTimeSegments(step: string): StepSegment[] {
  const segments: StepSegment[] = [];
  let lastIndex = 0;

  for (const match of step.matchAll(TIME_MENTION_REGEX)) {
    const matchIndex = match.index ?? 0;
    if (matchIndex > lastIndex) {
      segments.push({ type: "text", text: step.slice(lastIndex, matchIndex) });
    }

    const numExpr = match[1] ?? "";
    const unitRaw = match[2] ?? "minutes";
    const rangeParts = numExpr.split(/[-–]|to/i).map((p) => Number(p.trim()));
    const validNumbers = rangeParts.filter((n) => Number.isFinite(n) && n > 0);
    // For ranges like "6–7 minutes", choose the upper bound so users don't undercook, or fallback to first number
    const primaryValue =
      validNumbers.length > 1 ? validNumbers[validNumbers.length - 1] : (validNumbers[0] ?? 1);
    const seconds = Math.max(1, Math.round((primaryValue ?? 1) * unitToMultiplierSeconds(unitRaw)));

    segments.push({
      type: "time",
      text: match[0],
      seconds,
    });
    lastIndex = matchIndex + match[0].length;
  }

  if (lastIndex < step.length) {
    segments.push({ type: "text", text: step.slice(lastIndex) });
  }

  return segments.length > 0 ? segments : [{ type: "text", text: step }];
}

export function formatTimerCountdown(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (hrs > 0) return `${hrs}:${pad(mins)}:${pad(secs)}`;
  return `${pad(mins)}:${pad(secs)}`;
}

// ============================================================================
// 4. "PICK FOR ME" RANDOMIZER
// ============================================================================

export type RandomizerMood = "any" | "quick" | "vegetarian" | "spicy" | "savory" | "sweet";

export function filterRecipesForRandomizer(
  recipes: Recipe[],
  options: { mood: RandomizerMood; cuisine: string },
): Recipe[] {
  return recipes.filter((r) => {
    if (options.cuisine !== "all") {
      const hasCuisine = r.cuisine.some((c) => c.toLowerCase() === options.cuisine.toLowerCase());
      if (!hasCuisine) return false;
    }

    const hay = [r.title, r.flavor_profile ?? "", ...r.dietary_tags, ...r.meal_type]
      .join(" ")
      .toLowerCase();

    switch (options.mood) {
      case "quick":
        return r.prep_time_minutes != null && r.prep_time_minutes <= 20;
      case "vegetarian":
        return r.dietary_tags.some((t) => t.toLowerCase().includes("vegetarian"));
      case "spicy":
        return hay.includes("spicy") || hay.includes("chili") || hay.includes("numbing");
      case "savory":
        return (
          hay.includes("savory") ||
          hay.includes("smoky") ||
          hay.includes("umami") ||
          r.meal_type.some((m) => m.toLowerCase() === "dinner" || m.toLowerCase() === "lunch")
        );
      case "sweet":
        return hay.includes("sweet") || r.meal_type.some((m) => m.toLowerCase() === "dessert");
      case "any":
      default:
        return true;
    }
  });
}

// ============================================================================
// 5. NEEDS REVIEW / UNCATEGORIZED FILTER & QUICK MOOD BAR (UPGRADE PACK 3)
// ============================================================================

export function isQuickLinkRecipe(recipe: Recipe): boolean {
  if (recipe.sync_status === "quick_link" || recipe.sync_status === "needs_caption") return true;
  const meta = getResolvedRecipeMeta(recipe);
  if (meta.quickLinkNeedsCaption) return true;
  const flavorLower = (recipe.flavor_profile ?? "").toLowerCase();
  return flavorLower.includes("quick link / needs caption");
}

const GENERIC_QUICK_LINK_NAMES = new Set([
  "quick link",
  "needs caption",
  "uncategorized",
  "uncategorised",
  "media",
  "collection",
  "saved",
  "instagram",
  "reel",
  "post",
]);

export interface QuickLinkCardDetails {
  collectionName: string | null;
  shortcode: string | null;
  creatorName: string | null;
  headerLabel: string;
  displayTitle: string;
  failureReason: string | null;
}

export function getQuickLinkCardDetails(recipe: Recipe): QuickLinkCardDetails {
  const meta = getResolvedRecipeMeta(recipe);
  const creatorName = getRecipeCreatorName(recipe);
  const igMatch = recipe.source_url.match(/instagram\.com\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/i);
  const shortcode = igMatch?.[1] ?? null;

  let collectionName: string | null = null;
  const collectionCandidates = [...recipe.cuisine, ...(meta.tags ?? [])];
  for (const raw of collectionCandidates) {
    const cleaned = raw.trim();
    if (!cleaned) continue;
    if (GENERIC_QUICK_LINK_NAMES.has(cleaned.toLowerCase())) continue;
    collectionName = cleaned;
    break;
  }

  // Fallback: parse "<Collection> • <Shortcode>" from saved title if cuisine/tags lacked it
  if (!collectionName) {
    const parenMatch = recipe.title.match(/^Instagram Recipe \(([^•)]+)(?:\s*•\s*[^)]+)?\)$/i);
    if (parenMatch?.[1]) {
      const candidate = parenMatch[1].trim();
      if (
        candidate &&
        candidate !== shortcode &&
        !GENERIC_QUICK_LINK_NAMES.has(candidate.toLowerCase())
      ) {
        collectionName = candidate;
      }
    }
  }

  const trimmedTitle = recipe.title.trim();
  const isGenericTitle = !trimmedTitle || GENERIC_QUICK_LINK_NAMES.has(trimmedTitle.toLowerCase());

  const headerLabel = collectionName
    ? `${collectionName} Reel`
    : recipe.platform === "pinterest"
      ? "Pinterest Pin"
      : "Instagram Reel";

  const displayTitle = isGenericTitle
    ? collectionName && shortcode
      ? `Instagram Recipe (${collectionName} • ${shortcode})`
      : collectionName
        ? `${collectionName} Reel`
        : shortcode
          ? `Instagram Recipe (${shortcode})`
          : headerLabel
    : trimmedTitle;

  const reasonMatch = stripRecipeMeta(recipe.raw_text).match(/(?:^|\n)Reason:\s*(.+)$/im);
  const failureReason = meta.quickLinkReason?.trim() || reasonMatch?.[1]?.trim() || null;

  return {
    collectionName,
    shortcode,
    creatorName,
    headerLabel,
    displayTitle,
    failureReason,
  };
}

export function extractQuickLinkCollections(
  recipes: Recipe[],
): Array<{ name: string; count: number }> {
  const counts = new Map<string, { label: string; count: number }>();
  for (const r of recipes) {
    if (!isQuickLinkRecipe(r)) continue;
    const { collectionName } = getQuickLinkCardDetails(r);
    if (!collectionName) continue;
    const key = collectionName.toLowerCase();
    const existing = counts.get(key);
    if (existing) {
      existing.count++;
    } else {
      counts.set(key, { label: collectionName, count: 1 });
    }
  }
  return Array.from(counts.values())
    .map((e) => ({ name: e.label, count: e.count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export function getRecipeSyncErrorReason(recipe: Recipe): string | null {
  const meta = getResolvedRecipeMeta(recipe);
  const reasonMatch = stripRecipeMeta(recipe.raw_text).match(/(?:^|\n)Reason:\s*(.+)$/im);
  return meta.quickLinkReason?.trim() || reasonMatch?.[1]?.trim() || recipe.flavor_profile || null;
}

export function needsRecipeReview(recipe: Recipe): boolean {
  if (isQuickLinkRecipe(recipe)) return false;
  if (recipe.sync_status === "pending" || recipe.sync_status === "extracting") return false;

  const titleLower = recipe.title.toLowerCase();
  const flavorLower = (recipe.flavor_profile ?? "").toLowerCase();
  const rawLower = stripRecipeMeta(recipe.raw_text).toLowerCase();

  if (
    titleLower.includes("recipe not detected") ||
    flavorLower.includes("recipe not detected") ||
    rawLower.includes("recipe not detected")
  ) {
    return true;
  }

  const hasUncategorized =
    recipe.cuisine.length === 0 || recipe.cuisine.some((c) => /^uncategori[sz]ed$/i.test(c.trim()));
  const steps = Array.isArray(recipe.instructions) ? recipe.instructions : [];
  const hasIngredients = (recipe.recipe_ingredients?.length ?? 0) > 0;

  return hasUncategorized || !hasIngredients || steps.length === 0;
}

export type QuickMoodId =
  "must_try" | "under_15" | "low_cleanup" | "street_food_desis" | "high_protein" | "sweet_cravings";

export interface QuickMoodOption {
  id: QuickMoodId;
  label: string;
}

export const QUICK_MOODS: QuickMoodOption[] = [
  { id: "must_try", label: "🔥 Must-Try Queue" },
  { id: "under_15", label: "⚡ Under 15 Mins" },
  { id: "low_cleanup", label: "🧹 1-Pan / Low Cleanup" },
  { id: "street_food_desis", label: "🇮🇳 Street Food & Desis" },
  { id: "high_protein", label: "💪 High-Protein" },
  { id: "sweet_cravings", label: "🍰 Sweet Cravings" },
];

export function getLowCleanupEffortLabel(recipe: Recipe): string | null {
  const equipLower = recipe.equipment.map((e) => e.toLowerCase().trim()).filter(Boolean);
  const steps = Array.isArray(recipe.instructions) ? recipe.instructions.map(String) : [];
  const textHay = [recipe.title, ...recipe.dietary_tags, ...equipLower, ...steps]
    .join(" ")
    .toLowerCase();

  if (/\bno[\s-]?cook\b/.test(textHay)) return "No-Cook";
  if (
    equipLower.some((e) => e.includes("air fryer")) ||
    /\bair[\s-]?fry(er|ing)?\b/.test(textHay)
  ) {
    return "Air Fryer";
  }
  if (
    equipLower.length === 1 &&
    (equipLower[0]?.includes("blender") || equipLower[0]?.includes("food processor"))
  ) {
    return "Blender-Only";
  }
  if (/\b(one[\s-]?pan|one[\s-]?pot|sheet[\s-]?pan|single skillet)\b/.test(textHay)) {
    return "One-Pan";
  }
  if (
    equipLower.length === 1 &&
    steps.length > 0 &&
    steps.length <= 5 &&
    (recipe.prep_time_minutes == null || recipe.prep_time_minutes <= 25)
  ) {
    return "1-Vessel";
  }
  return null;
}

export function isLowCleanupRecipe(recipe: Recipe): boolean {
  return getLowCleanupEffortLabel(recipe) !== null;
}

export function matchesQuickMood(
  recipe: Recipe,
  mood: QuickMoodId,
  meta?: RecipeCompanionMeta,
): boolean {
  const resolvedMeta = meta ?? getResolvedRecipeMeta(recipe);
  const hay = [
    recipe.title,
    recipe.flavor_profile ?? "",
    ...recipe.cuisine,
    ...recipe.meal_type,
    ...recipe.dietary_tags,
    ...recipe.recipe_ingredients.map((i) => `${i.canonical_name} ${i.display_text}`),
  ]
    .join(" ")
    .toLowerCase();

  switch (mood) {
    case "must_try":
      return Boolean(resolvedMeta.mustTry);
    case "under_15":
      return recipe.prep_time_minutes != null && recipe.prep_time_minutes <= 15;
    case "low_cleanup":
      return isLowCleanupRecipe(recipe);
    case "street_food_desis":
      return /indian|desi|pakistani|south asian|street food|chaat|paneer|masala|biryani|samosa|dosa|tikka|pakora|pav|bhaji|momos|vada|chutney|paratha|kathi|golgappa|pani puri|tandoori|tadka|chole|dal|lassi/.test(
        hay,
      );
    case "high_protein":
      if ((resolvedMeta.nutrition?.protein_g ?? 0) >= 25) return true;
      return /high-protein|high protein|protein|chicken|beef|steak|salmon|tuna|shrimp|fish|tofu|paneer|tempeh|lentil|chickpea|turkey|pork|egg|greek yogurt/.test(
        hay,
      );
    case "sweet_cravings":
      return (
        recipe.meal_type.some((m) => /dessert|sweet|baking/i.test(m)) ||
        /sweet|dessert|cake|cookie|brownie|chocolate|pudding|ice cream|tiramisu|cheesecake|tart|pie|muffin|pancake|waffle|gulab|halwa|kheer|ladoo|barfi|mithai|caramel|custard/.test(
          hay,
        )
      );
    default:
      return true;
  }
}

// ============================================================================
// 6. INLINE INGREDIENT MEASUREMENTS IN STEPS
// ============================================================================

export interface StepRichSegment {
  type: "text" | "time" | "measurement";
  text: string;
  seconds?: number | undefined;
  amountHint?: string | undefined;
}

const MEASUREMENT_UNITS_PATTERN =
  "(?:tbsp|tablespoons?|tsp|teaspoons?|cups?|ml|liters?|l|kg|grams?|g|ounces?|oz|pounds?|lbs?|cloves?|slices?|pieces?|pcs|pinch(?:es)?|handfuls?|cans?|sprigs?|bunches?|stalks?)";

const STOP_FOLLOWING_WORDS = new Set([
  "for",
  "and",
  "or",
  "to",
  "into",
  "with",
  "in",
  "on",
  "over",
  "until",
  "then",
  "while",
  "about",
  "more",
  "at",
  "from",
  "by",
  "as",
]);

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractLeadingAmountFromDisplay(displayText: string): string | null {
  let normalized = displayText.trim();
  for (const [uni, ascii] of Object.entries(UNICODE_FRACTIONS)) {
    normalized = normalized.replaceAll(uni, ` ${ascii}`);
  }
  normalized = normalized.replace(/\s+/g, " ").trim();

  const match = normalized.match(
    new RegExp(
      `^(\\d+(?:\\s+\\d+\\/\\d+|\\/\\d+|\\.\\d+)?(?:\\s*[-–]\\s*\\d+(?:\\s+\\d+\\/\\d+|\\/\\d+|\\.\\d+)?)?\\s*${MEASUREMENT_UNITS_PATTERN}?)\\b`,
      "i",
    ),
  );
  if (!match?.[1]) return null;
  return match[1].trim();
}

export function parseStepWithInlineMeasurements(
  step: string,
  ingredients: Ingredient[] = [],
  scale = 1,
): StepRichSegment[] {
  const timeSegments = parseStepTimeSegments(step);

  // Sort longest canonical names first so multi-word ingredients ("soy sauce", "garlic cloves") match cleanly
  const ingredientCandidates = ingredients
    .map((ing) => {
      const canonical = ing.canonical_name.trim();
      const scaledDisplay = scaleIngredientText(ing.display_text, scale);
      const amountHint = extractLeadingAmountFromDisplay(scaledDisplay);
      return {
        canonical,
        lower: canonical.toLowerCase(),
        amountHint,
      };
    })
    .filter((i) => i.lower.length >= 3)
    .sort((a, b) => b.lower.length - a.lower.length);

  const canonicalAlternation = ingredientCandidates.map((c) => escapeRegex(c.lower)).join("|");
  const candidateByLower = new Map(ingredientCandidates.map((c) => [c.lower, c]));

  const inlineMeasureRegex = new RegExp(
    `\\b(\\d+(?:\\s+\\d+\\/\\d+|\\/\\d+|\\.\\d+)?(?:\\s*[-–]\\s*\\d+(?:\\s+\\d+\\/\\d+|\\/\\d+|\\.\\d+)?)?\\s*${MEASUREMENT_UNITS_PATTERN})\\b(?:\\s+(?:of\\s+)?(${
      canonicalAlternation ? `(?:${canonicalAlternation})\\b|` : ""
    }[a-z]+))?`,
    "gi",
  );

  const annotatedIngredients = new Set<string>();
  const finalSegments: StepRichSegment[] = [];

  for (const seg of timeSegments) {
    if (seg.type === "time") {
      finalSegments.push({ type: "time", text: seg.text, seconds: seg.seconds });
      continue;
    }

    const chunk = seg.text;
    const occupied: Array<{
      start: number;
      end: number;
      text: string;
      amountHint?: string | undefined;
    }> = [];

    // Pass 1: Match explicit measurement quantities (e.g. "2 tbsp oil", "200g paneer")
    for (const m of chunk.matchAll(inlineMeasureRegex)) {
      const start = m.index ?? 0;
      const qtyAndUnit = m[1] ?? "";
      const trailingWord = m[2]?.trim() ?? "";

      let fullText = qtyAndUnit;
      if (trailingWord && !STOP_FOLLOWING_WORDS.has(trailingWord.toLowerCase())) {
        // Slice exact length from chunk starting at `start` up to end of trailingWord
        const fullMatch = m[0];
        fullText = fullMatch;
        if (candidateByLower.has(trailingWord.toLowerCase())) {
          annotatedIngredients.add(trailingWord.toLowerCase());
        }
      }

      const displayText = scale !== 1 ? scaleIngredientText(fullText, scale) : fullText;
      occupied.push({
        start,
        end: start + fullText.length,
        text: displayText,
      });
    }

    // Pass 2: Match ingredient canonical names mentioned without explicit inline measurements
    if (canonicalAlternation) {
      const ingRegex = new RegExp(`\\b(${canonicalAlternation})\\b`, "gi");
      for (const m of chunk.matchAll(ingRegex)) {
        const start = m.index ?? 0;
        const end = start + m[0].length;
        const overlaps = occupied.some((o) => start < o.end && end > o.start);
        if (overlaps) continue;

        const lower = m[0].toLowerCase();
        const candidate = candidateByLower.get(lower);
        if (!candidate?.amountHint) continue;
        if (annotatedIngredients.has(lower)) continue;

        annotatedIngredients.add(lower);
        occupied.push({
          start,
          end,
          text: m[0],
          amountHint: candidate.amountHint,
        });
      }
    }

    occupied.sort((a, b) => a.start - b.start);

    let cursor = 0;
    for (const hit of occupied) {
      if (hit.start < cursor) continue;
      if (hit.start > cursor) {
        finalSegments.push({ type: "text", text: chunk.slice(cursor, hit.start) });
      }
      finalSegments.push({
        type: "measurement",
        text: hit.text,
        ...(hit.amountHint ? { amountHint: hit.amountHint } : {}),
      });
      cursor = hit.end;
    }

    if (cursor < chunk.length) {
      finalSegments.push({ type: "text", text: chunk.slice(cursor) });
    }
  }

  return finalSegments.length > 0 ? finalSegments : [{ type: "text", text: step }];
}

// ============================================================================
// 7. WHATSAPP / CLEAN TEXT SHARE & JSON VAULT BACKUP & PAIRING MATCHING
// ============================================================================

export function formatRecipeShareText(recipe: Recipe, scale = 1): string {
  const steps = Array.isArray(recipe.instructions) ? recipe.instructions.map(String) : [];
  const lines: string[] = [];

  lines.push(`*${recipe.title}*`);

  const metaParts: string[] = [];
  if (recipe.prep_time_minutes != null) metaParts.push(`Prep: ${recipe.prep_time_minutes} min`);
  if (recipe.difficulty) metaParts.push(`Difficulty: ${recipe.difficulty}`);
  if (recipe.cuisine.length > 0) metaParts.push(recipe.cuisine.join(", "));
  if (metaParts.length > 0) lines.push(metaParts.join(" | "));

  if (recipe.recipe_ingredients.length > 0) {
    lines.push("");
    lines.push(`Ingredients${scale !== 1 ? ` (${scale}x)` : ""}:`);
    for (const ing of recipe.recipe_ingredients) {
      lines.push(`- ${scaleIngredientText(ing.display_text, scale)}`);
    }
  }

  if (steps.length > 0) {
    lines.push("");
    lines.push("Steps:");
    steps.forEach((step, idx) => {
      lines.push(`${idx + 1}. ${step}`);
    });
  }

  if (recipe.source_url) {
    lines.push("");
    lines.push(`Original Video: ${recipe.source_url}`);
  }

  return lines.join("\n");
}

export function buildVaultBackupPayload(recipes: Recipe[]) {
  let mealPlan: unknown = null;
  let shoppingList: unknown = [];

  if (typeof window !== "undefined") {
    try {
      const mp = window.localStorage.getItem("syncchef_meal_plan_v1");
      if (mp) mealPlan = JSON.parse(mp);
    } catch {
      mealPlan = null;
    }
    try {
      const sl = window.localStorage.getItem("syncchef_shopping_list_v1");
      if (sl) shoppingList = JSON.parse(sl);
    } catch {
      shoppingList = [];
    }
  }

  return {
    app: "SyncChef",
    version: 1,
    exportedAt: new Date().toISOString(),
    recipeCount: recipes.length,
    recipes: recipes.map((r) => {
      const meta = getResolvedRecipeMeta(r);
      const creatorName = getRecipeCreatorName(r);
      return {
        id: r.id,
        title: r.title,
        platform: r.platform,
        creator_name: creatorName,
        source_url: r.source_url,
        thumbnail_url: r.thumbnail_url,
        cuisine: r.cuisine,
        meal_type: r.meal_type,
        prep_time_minutes: r.prep_time_minutes,
        difficulty: r.difficulty,
        equipment: r.equipment,
        dietary_tags: r.dietary_tags,
        flavor_profile: r.flavor_profile,
        instructions: r.instructions,
        ingredients: r.recipe_ingredients.map((i) => ({
          canonical_name: i.canonical_name,
          display_text: i.display_text,
          category: i.category,
        })),
        notes_and_caption: stripRecipeMeta(r.raw_text),
        must_try: Boolean(meta.mustTry),
        nutrition: meta.nutrition ?? null,
        journal: meta.journal ?? null,
        created_at: r.created_at,
      };
    }),
    mealPlan,
    shoppingList,
    cookbooks: readCustomCookbooks(),
  };
}

export function downloadVaultBackupJson(recipes: Recipe[]): string {
  const payload = buildVaultBackupPayload(recipes);
  const dateStamp = new Date().toISOString().slice(0, 10);
  const filename = `syncchef-vault-backup-${dateStamp}.json`;
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return filename;
}

export function findMatchingVaultRecipesForPairing(
  recipes: Recipe[],
  pairing: { name: string; keywords?: string[] | undefined },
  currentRecipeId: string,
): Recipe[] {
  const terms = new Set<string>();
  const cleanTokens = (str: string) =>
    str
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter(
        (w) =>
          w.length >= 3 &&
          !["with", "and", "the", "for", "side", "dish", "fresh", "warm", "iced"].includes(w),
      );

  cleanTokens(pairing.name).forEach((t) => terms.add(t));
  (pairing.keywords ?? []).forEach((kw) => cleanTokens(kw).forEach((t) => terms.add(t)));

  if (terms.size === 0) return [];

  const scored = recipes
    .filter((r) => r.id !== currentRecipeId)
    .map((r) => {
      const hay = [
        r.title,
        ...r.meal_type,
        ...r.cuisine,
        ...r.recipe_ingredients.map((i) => i.canonical_name),
      ]
        .join(" ")
        .toLowerCase();
      const titleLower = r.title.toLowerCase();

      let score = 0;
      for (const term of terms) {
        if (titleLower.includes(term)) score += 3;
        else if (hay.includes(term)) score += 1;
      }
      return { recipe: r, score };
    })
    .filter((entry) => entry.score >= 3)
    .sort((a, b) => b.score - a.score);

  return scored.slice(0, 2).map((s) => s.recipe);
}

// ============================================================================
// 8. UPGRADE PACK 4: ZERO-WASTE LEFTOVER CHAIN, FLAVOR BADGES & PREP SELECTION
// ============================================================================

const PERISHABLE_INGREDIENT_RULES: Array<{ label: string; keywords: string[] }> = [
  { label: "Paneer", keywords: ["paneer"] },
  { label: "Spinach", keywords: ["spinach", "palak"] },
  { label: "Mushrooms", keywords: ["mushroom", "shiitake", "cremini", "portobello"] },
  { label: "Cream", keywords: ["heavy cream", "whipping cream", "double cream", "cream", "malai"] },
  { label: "Yogurt", keywords: ["yogurt", "greek yogurt", "curd", "dahi"] },
  {
    label: "Cheese",
    keywords: ["mozzarella", "cheddar", "parmesan", "ricotta", "mascarpone", "feta", "cheese"],
  },
  {
    label: "Fresh Herbs",
    keywords: [
      "cilantro",
      "coriander",
      "mint",
      "basil",
      "parsley",
      "dill",
      "chives",
      "curry leaves",
    ],
  },
  { label: "Scallions", keywords: ["scallion", "green onion", "spring onion"] },
  { label: "Fresh Ginger", keywords: ["ginger"] },
  { label: "Lemon / Lime", keywords: ["lemon", "lime"] },
  { label: "Tomatoes", keywords: ["tomato", "cherry tomato"] },
  { label: "Zucchini", keywords: ["zucchini", "courgette"] },
  { label: "Bell Pepper", keywords: ["bell pepper", "capsicum"] },
  { label: "Eggplant", keywords: ["eggplant", "aubergine", "brinjal"] },
  { label: "Broccoli / Cauliflower", keywords: ["broccoli", "cauliflower"] },
  { label: "Cabbage", keywords: ["cabbage"] },
  { label: "Avocado", keywords: ["avocado"] },
  { label: "Cucumber", keywords: ["cucumber"] },
  { label: "Chicken", keywords: ["chicken"] },
  { label: "Eggs", keywords: ["egg", "eggs", "egg yolk"] },
  { label: "Tofu / Tempeh", keywords: ["tofu", "tempeh"] },
  { label: "Seafood", keywords: ["salmon", "shrimp", "prawn", "fish", "tuna"] },
  { label: "Coconut Milk", keywords: ["coconut milk", "coconut cream"] },
  { label: "Milk / Buttermilk", keywords: ["buttermilk", "whole milk", "milk"] },
  {
    label: "Berries / Fruit",
    keywords: ["mango", "berry", "berries", "strawberry", "blueberry", "banana", "apple"],
  },
  { label: "Bread / Wraps", keywords: ["tortilla", "naan", "pita", "bread", "brioche", "bun"] },
];

function extractPerishableLabels(recipe: Recipe): string[] {
  const matched = new Set<string>();
  const hayList = recipe.recipe_ingredients.map((i) =>
    `${i.canonical_name} ${i.display_text}`.toLowerCase(),
  );

  for (const rule of PERISHABLE_INGREDIENT_RULES) {
    const found = hayList.some((hay) =>
      rule.keywords.some((kw) => {
        if (kw === "cream" && hay.includes("ice cream")) return false;
        if (kw === "milk" && hay.includes("coconut milk")) return false;
        return hay.includes(kw);
      }),
    );
    if (found) matched.add(rule.label);
  }

  return Array.from(matched);
}

export interface LeftoverChainMatch {
  recipe: Recipe;
  sharedPerishables: string[];
  overlapScore: number;
}

export function findZeroWasteLeftoverMatches(
  currentRecipe: Recipe,
  allRecipes: Recipe[],
  limit = 3,
): LeftoverChainMatch[] {
  const currentPerishables = new Set(extractPerishableLabels(currentRecipe));
  if (currentPerishables.size === 0) return [];

  const matches: LeftoverChainMatch[] = [];

  for (const candidate of allRecipes) {
    if (candidate.id === currentRecipe.id) continue;
    const candidatePerishables = extractPerishableLabels(candidate);
    const shared = candidatePerishables.filter((label) => currentPerishables.has(label));
    if (shared.length === 0) continue;

    matches.push({
      recipe: candidate,
      sharedPerishables: shared,
      overlapScore: shared.length,
    });
  }

  matches.sort((a, b) => {
    if (b.overlapScore !== a.overlapScore) return b.overlapScore - a.overlapScore;
    return (a.recipe.prep_time_minutes ?? 999) - (b.recipe.prep_time_minutes ?? 999);
  });

  return matches.slice(0, limit);
}

const SENSORY_FLAVOR_RULES: Array<{ badge: string; pattern: RegExp }> = [
  {
    badge: "Fiery",
    pattern:
      /\b(spicy|fiery|chili|chilli|sriracha|gochujang|habanero|jalapeno|cayenne|numbing|sichuan|vindaloo|peri|hot sauce|red pepper flakes)\b/i,
  },
  {
    badge: "Tangy & Bright",
    pattern:
      /\b(tangy|bright|zesty|lime|lemon|citrus|tamarind|amchur|vinegar|sumac|yuzu|chaat|pickle|sour)\b/i,
  },
  {
    badge: "Umami Bomb",
    pattern:
      /\b(umami|miso|soy sauce|tamari|fish sauce|oyster sauce|mushroom|parmesan|worcestershire|fermented|broth|teriyaki|savory)\b/i,
  },
  {
    badge: "Smoky & Spiced",
    pattern:
      /\b(smoky|charred|tandoori|cumin|garam masala|cardamom|smoked paprika|chipotle|roasted|masala|tikka|tadka)\b/i,
  },
  {
    badge: "Creamy & Rich",
    pattern:
      /\b(creamy|rich|velvety|silky|heavy cream|mascarpone|butter|ghee|coconut milk|makhani|alfredo|cheesy|avocado)\b/i,
  },
  {
    badge: "Crisp & Crunchy",
    pattern:
      /\b(crispy|crunchy|crunch|crackling|tempura|panko|air-fried|air fryer|pakora|samosa|toasted|flaky)\b/i,
  },
  {
    badge: "Sweet-Heavy",
    pattern:
      /\b(sweet|dessert|caramel|honey|maple|condensed milk|jaggery|chocolate|brownie|cake|cookie|halwa|gulab|kheer|glaze)\b/i,
  },
  {
    badge: "Herbaceous",
    pattern: /\b(herbaceous|cilantro|basil|mint|parsley|dill|pesto|chutney|scallion)\b/i,
  },
];

export function deriveSensoryFlavorBadges(recipe: Recipe): string[] {
  const hay = [
    recipe.flavor_profile ?? "",
    recipe.title,
    ...recipe.meal_type,
    ...recipe.dietary_tags,
    ...recipe.recipe_ingredients.map((i) => `${i.canonical_name} ${i.display_text}`),
  ].join(" ");

  const badges: string[] = [];
  for (const rule of SENSORY_FLAVOR_RULES) {
    if (rule.pattern.test(hay)) {
      badges.push(rule.badge);
    }
    if (badges.length >= 3) break;
  }

  return badges;
}

export function getUniqueRecipesFromIds(recipes: Recipe[], recipeIds: string[]): Recipe[] {
  const byId = new Map(recipes.map((r) => [r.id, r]));
  const seen = new Set<string>();
  const resolved: Recipe[] = [];
  for (const id of recipeIds) {
    if (seen.has(id)) continue;
    const match = byId.get(id);
    if (match) {
      seen.add(id);
      resolved.push(match);
    }
  }
  return resolved;
}

// ============================================================================
// 9. UPGRADE PACK 5: COOKING TIMELINE & "MAKE AGAIN" FAVORITES
// ============================================================================

export interface CookingHistoryEntry {
  recipe: Recipe;
  cookedAt: string;
  rating: number | null;
  notes: string;
}

export function buildCookingHistory(
  recipes: Recipe[],
  metaOverride?: (recipe: Recipe) => RecipeCompanionMeta,
): {
  timeline: CookingHistoryEntry[];
  makeAgainFavorites: CookingHistoryEntry[];
} {
  const entries: CookingHistoryEntry[] = [];

  for (const recipe of recipes) {
    const meta = metaOverride ? metaOverride(recipe) : getResolvedRecipeMeta(recipe);
    const journal = meta.journal;
    if (!journal?.cooked) continue;
    entries.push({
      recipe,
      cookedAt: journal.updatedAt || recipe.created_at,
      rating: journal.rating ?? null,
      notes: journal.notes ?? "",
    });
  }

  const timeline = [...entries].sort(
    (a, b) => new Date(b.cookedAt).getTime() - new Date(a.cookedAt).getTime(),
  );

  const makeAgainFavorites = [...entries]
    .filter((e) => e.rating != null && e.rating >= 4)
    .sort((a, b) => {
      const rDiff = (b.rating ?? 0) - (a.rating ?? 0);
      if (rDiff !== 0) return rDiff;
      return new Date(b.cookedAt).getTime() - new Date(a.cookedAt).getTime();
    });

  return {
    timeline,
    makeAgainFavorites:
      makeAgainFavorites.length > 0 ? makeAgainFavorites.slice(0, 6) : timeline.slice(0, 4),
  };
}

// ============================================================================
// 10. UPGRADE PACK 6: CREATOR HUB, VERSION COMPARISON, VISUAL DONENESS CUES
// ============================================================================

export interface CreatorHubEntry {
  creatorName: string;
  normalizedKey: string;
  recipeCount: number;
  platforms: string[];
  recipes: Recipe[];
}

export function buildCreatorHub(recipes: Recipe[]): CreatorHubEntry[] {
  const byKey = new Map<
    string,
    { creatorName: string; platforms: Set<string>; recipes: Recipe[] }
  >();

  for (const recipe of recipes) {
    const rawCreator = getRecipeCreatorName(recipe);
    if (!rawCreator) continue;
    const key = rawCreator.toLowerCase();
    const entry = byKey.get(key);
    if (entry) {
      entry.recipes.push(recipe);
      entry.platforms.add(recipe.platform);
    } else {
      byKey.set(key, {
        creatorName: rawCreator,
        platforms: new Set([recipe.platform]),
        recipes: [recipe],
      });
    }
  }

  return Array.from(byKey.entries())
    .map(([normalizedKey, val]) => ({
      creatorName: val.creatorName,
      normalizedKey,
      recipeCount: val.recipes.length,
      platforms: Array.from(val.platforms),
      recipes: val.recipes,
    }))
    .sort((a, b) => b.recipeCount - a.recipeCount || a.creatorName.localeCompare(b.creatorName));
}

const DISH_MODIFIER_WORDS = new Set([
  ...TITLE_FILLER_WORDS,
  "classic",
  "traditional",
  "street",
  "spicy",
  "crispy",
  "creamy",
  "cheesy",
  "garlic",
  "butter",
  "roasted",
  "baked",
  "fried",
  "air",
  "fryer",
  "one",
  "pan",
  "pot",
  "skillet",
  "healthy",
  "high",
  "protein",
  "vegan",
  "vegetarian",
  "veg",
  "keto",
  "gluten",
  "free",
  "ultimate",
  "perfect",
  "restaurant",
  "min",
  "mins",
  "minute",
  "minutes",
  "bombay",
  "mumbai",
  "delhi",
  "indian",
  "japanese",
  "korean",
  "italian",
  "thai",
  "mexican",
  "sichuan",
  "schezwan",
  "loaded",
  "super",
  "lazy",
  "weeknight",
  "midnight",
]);

const SIGNATURE_SINGLE_DISH_ANCHORS = new Set([
  "lasagna",
  "frankie",
  "tiramisu",
  "shakshuka",
  "risotto",
  "biryani",
  "ramen",
  "gnocchi",
  "focaccia",
  "cheesecake",
  "paella",
  "falafel",
  "pad",
  "carbonara",
  "bolognese",
  "pesto",
  "alfredo",
  "teriyaki",
  "tikka",
  "pav",
  "chole",
  "dosa",
  "samosa",
  "momos",
  "dumplings",
  "quesadilla",
  "enchiladas",
  "brownies",
  "cookies",
  "tacos",
  "noodles",
  "pasta",
  "curry",
  "sandwich",
  "wrap",
  "pizza",
  "pancakes",
]);

const GENERIC_DISH_ANCHORS = new Set([
  "noodles",
  "pasta",
  "curry",
  "sandwich",
  "wrap",
  "pizza",
  "tacos",
  "cookies",
  "pancakes",
  "salad",
  "soup",
  "rice",
  "bowl",
  "chicken",
  "paneer",
  "tofu",
  "egg",
  "eggs",
]);

export function extractDishCoreTokens(title: string): string[] {
  return title
    .toLowerCase()
    .replace(/\b\d+\s*[-]?\s*(?:min|mins|minute|minutes)\b/g, " ")
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !DISH_MODIFIER_WORDS.has(w));
}

export function areSimilarDishVersions(titleA: string, titleB: string): boolean {
  const normA = normalizeRecipeTitle(titleA);
  const normB = normalizeRecipeTitle(titleB);
  if (normA && normB && normA === normB) return true;

  const coreA = extractDishCoreTokens(titleA);
  const coreB = extractDishCoreTokens(titleB);
  if (coreA.length === 0 || coreB.length === 0) return false;

  const setA = new Set(coreA);
  const setB = new Set(coreB);
  const shared = Array.from(setA).filter((t) => setB.has(t));
  if (shared.length === 0) return false;

  const minLen = Math.min(setA.size, setB.size);
  const unionLen = new Set([...setA, ...setB]).size;
  const jaccard = unionLen > 0 ? shared.length / unionLen : 0;

  // Same exact distinctive dish name (e.g. "Lasagna", "Frankie", "Tiramisu", "Shakshuka")
  if (shared.some((w) => SIGNATURE_SINGLE_DISH_ANCHORS.has(w) && !GENERIC_DISH_ANCHORS.has(w))) {
    return true;
  }

  // Multi-word core overlap (e.g. "Chili Oil Noodles" vs "Garlic Chili Oil Ramen Noodles")
  if (shared.length >= 2 && (jaccard >= 0.45 || shared.length / minLen >= 0.66)) {
    return true;
  }

  return jaccard >= 0.65;
}

export interface SimilarDishGroup {
  id: string;
  dishName: string;
  recipes: Recipe[];
}

function formatDishGroupTitle(recipes: Recipe[]): string {
  const counts = new Map<string, number>();
  for (const r of recipes) {
    for (const token of extractDishCoreTokens(r.title)) {
      counts.set(token, (counts.get(token) ?? 0) + 1);
    }
  }
  const sharedTokens = Array.from(counts.entries())
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1])
    .map(([token]) => token.charAt(0).toUpperCase() + token.slice(1));

  if (sharedTokens.length > 0) {
    return sharedTokens.slice(0, 3).join(" ");
  }
  return recipes[0]?.title ?? "Similar Dish";
}

export function findSimilarDishGroups(recipes: Recipe[]): SimilarDishGroup[] {
  const n = recipes.length;
  const visited = new Set<string>();
  const groups: SimilarDishGroup[] = [];

  for (let i = 0; i < n; i++) {
    const seed = recipes[i];
    if (!seed || visited.has(seed.id)) continue;

    const cluster: Recipe[] = [seed];
    visited.add(seed.id);

    // Expand cluster transitively against already-clustered titles
    let changed = true;
    while (changed) {
      changed = false;
      for (let j = 0; j < n; j++) {
        const cand = recipes[j];
        if (!cand || visited.has(cand.id)) continue;
        if (cluster.some((member) => areSimilarDishVersions(member.title, cand.title))) {
          cluster.push(cand);
          visited.add(cand.id);
          changed = true;
        }
      }
    }

    if (cluster.length >= 2) {
      const dishName = formatDishGroupTitle(cluster);
      groups.push({
        id: `sim_${cluster
          .map((r) => r.id)
          .join("_")
          .slice(0, 36)}`,
        dishName,
        recipes: cluster,
      });
    }
  }

  return groups.sort((a, b) => b.recipes.length - a.recipes.length);
}

export function findSimilarVersionsForRecipe(target: Recipe, allRecipes: Recipe[]): Recipe[] {
  return allRecipes.filter(
    (other) => other.id !== target.id && areSimilarDishVersions(target.title, other.title),
  );
}

export interface CookingStepRichSegment {
  type: "text" | "time" | "measurement" | "cue";
  text: string;
  seconds?: number | undefined;
  amountHint?: string | undefined;
}

const DONENESS_SENSORY_ANCHORS =
  "(?:golden(?:\\s+brown)?|deep\\s+golden|light\\s+brown|browned|caramelized|caramelizes|translucent|soft(?:ened)?|tender|wilt(?:ed|s)?|blister(?:ed|s)?|char(?:red|s)?|crisp(?:y|ed|s)?|crunchy|bubbl(?:ing|y|es)|simmer(?:ing)?|thicken(?:s|ed)?|coats?\\s+the\\s+back|glossy|glaze[sd]?|reduce[sd]?|evaporate[sd]?|absorbe[sd]?|oil\\s+separates?|ghee\\s+separates?|fat\\s+renders?|fragrant|aromatic|aroma|nutty|raw\\s+smell|melt(?:s|ed)|ooz(?:ing|es)|puff(?:s|ed)?\\s+up|doubled\\s+in\\s+size|set(?:s)?|firm|al\\s+dente|peaks?\\s+form|stiff\\s+peaks|soft\\s+peaks|ribbon\\s+stage|sizzl(?:ing|es)|crispy\\s+edges|fork[\\s-]tender|knife[\\s-]tender|opaque|flak(?:es|y)|internal\\s+temp|cooked\\s+through|no\\s+longer\\s+pink|dry\\s+to\\s+touch|pulls?\\s+away|clean\\s+toothpick|toothpick\\s+comes\\s+out\\s+clean|lightly\\s+toasted|deeply\\s+toasted|smoking\\s+hot|shimmering)";

const VISUAL_DONENESS_CUE_REGEX = new RegExp(
  `\\b(?:(?:until|till)\\s+(?:(?!\\b(?:until|till)\\b)[^.,!?;]){0,55}?${DONENESS_SENSORY_ANCHORS}(?:\\s+(?:and|or|at|on|around|along)\\s+(?:the\\s+)?(?:edges|sides|top|bottom|surface|crisp(?:y|ed)?|browned|golden(?:\\s+brown)?|bubbl(?:ing|y)|fragrant|tender|translucent|caramelized|thickened|melted|set)){0,2}|to\\s+(?:a\\s+)?(?:golden\\s+brown|deep\\s+golden|crisp|light\\s+golden|caramelized|rolling\\s+boil|gentle\\s+simmer|ribbon\\s+stage|stiff\\s+peaks|soft\\s+peaks))`,
  "gi",
);

function trimCueBeforeTrailingTimeOrComma(rawCue: string): string {
  // Trim trailing clauses like ", about 5 minutes", ", for 3–4 mins", or ", then ..."
  let cleaned =
    rawCue.split(
      /(?:,\s*(?:about|approx\.?|roughly|around|for|then|and\s+then|or\s+until)\b|;\s*)/i,
    )[0] ?? rawCue;
  cleaned = cleaned.replace(
    /\s+\bfor\s+\d+(?:\s*[-–to]+\s*\d+)?\s*(?:secs?|seconds?|mins?|minutes?|hrs?|hours?)\b.*$/i,
    "",
  );
  cleaned = cleaned.replace(/[,:;.\s]+$/, "").trim();
  return cleaned;
}

export function extractVisualDonenessCues(step: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();

  for (const m of step.matchAll(VISUAL_DONENESS_CUE_REGEX)) {
    const candidate = trimCueBeforeTrailingTimeOrComma(m[0]);
    if (candidate.length < 6 || candidate.length > 90) continue;
    const key = candidate.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      found.push(candidate);
    }
  }
  return found;
}

export function parseCookingStepSegments(
  step: string,
  ingredients: Ingredient[] = [],
  scale = 1,
): { segments: CookingStepRichSegment[]; cues: string[] } {
  const baseSegments = parseStepWithInlineMeasurements(step, ingredients, scale);
  const cues = extractVisualDonenessCues(step);
  if (cues.length === 0) {
    return { segments: baseSegments, cues: [] };
  }

  const cueRegex = new RegExp(
    `(${cues
      .map((c) => escapeRegex(c))
      .sort((a, b) => b.length - a.length)
      .join("|")})`,
    "gi",
  );

  const enriched: CookingStepRichSegment[] = [];
  for (const seg of baseSegments) {
    if (seg.type !== "text") {
      enriched.push(seg);
      continue;
    }

    let cursor = 0;
    for (const m of seg.text.matchAll(cueRegex)) {
      const idx = m.index ?? 0;
      if (idx > cursor) {
        enriched.push({ type: "text", text: seg.text.slice(cursor, idx) });
      }
      enriched.push({ type: "cue", text: m[0] });
      cursor = idx + m[0].length;
    }
    if (cursor < seg.text.length) {
      enriched.push({ type: "text", text: seg.text.slice(cursor) });
    }
  }

  return { segments: enriched, cues };
}

// ============================================================================
// 11. UPGRADE PACK 7: FOOD DNA ANALYTICS & LIVE SCALED NUTRITION CALCULATOR
// ============================================================================

export interface FoodDnaStats {
  totalRecipes: number;
  cookedCount: number;
  savedOnlyCount: number;
  cookedPct: number;
  topCuisines: Array<{ name: string; count: number; pct: number }>;
  topIngredients: Array<{ name: string; count: number }>;
  sweetCount: number;
  savoryCount: number;
  sweetPct: number;
  savoryPct: number;
  platformSplit: Array<{
    platform: "youtube" | "instagram" | "pinterest";
    label: string;
    count: number;
    pct: number;
  }>;
}

const SKIPPED_DNA_INGREDIENTS = new Set(["water", "ice", "ice cubes", "warm water", "cold water"]);

export function computeFoodDnaStats(recipes: Recipe[]): FoodDnaStats {
  const totalRecipes = recipes.length;
  let cookedCount = 0;
  let sweetCount = 0;
  const cuisineCounts = new Map<string, number>();
  const ingredientCounts = new Map<string, { label: string; count: number }>();
  const platformCounts: Record<"youtube" | "instagram" | "pinterest", number> = {
    youtube: 0,
    instagram: 0,
    pinterest: 0,
  };

  for (const r of recipes) {
    const meta = getResolvedRecipeMeta(r);
    if (meta.journal?.cooked) cookedCount++;

    if (r.platform === "youtube" || r.platform === "instagram" || r.platform === "pinterest") {
      platformCounts[r.platform]++;
    }

    if (matchesQuickMood(r, "sweet_cravings", meta)) {
      sweetCount++;
    }

    const seenCuisineForRecipe = new Set<string>();
    for (const rawC of r.cuisine) {
      const cleaned = rawC.trim();
      if (!cleaned || /^uncategori[sz]ed$/i.test(cleaned)) continue;
      const key = cleaned.toLowerCase();
      if (seenCuisineForRecipe.has(key)) continue;
      seenCuisineForRecipe.add(key);
      cuisineCounts.set(cleaned, (cuisineCounts.get(cleaned) ?? 0) + 1);
    }

    const seenIngForRecipe = new Set<string>();
    for (const ing of r.recipe_ingredients) {
      const canon = ing.canonical_name.trim().toLowerCase();
      if (!canon || SKIPPED_DNA_INGREDIENTS.has(canon) || seenIngForRecipe.has(canon)) continue;
      seenIngForRecipe.add(canon);
      const displayLabel = canon.replace(/\b\w/g, (ch) => ch.toUpperCase());
      const existing = ingredientCounts.get(canon);
      if (existing) {
        existing.count++;
      } else {
        ingredientCounts.set(canon, { label: displayLabel, count: 1 });
      }
    }
  }

  const totalCuisineMentions = Array.from(cuisineCounts.values()).reduce((sum, n) => sum + n, 0);
  const topCuisines = Array.from(cuisineCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 6)
    .map(([name, count]) => ({
      name,
      count,
      pct: totalCuisineMentions > 0 ? Math.round((count / totalCuisineMentions) * 100) : 0,
    }));

  const topIngredients = Array.from(ingredientCounts.values())
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, 8)
    .map((entry) => ({ name: entry.label, count: entry.count }));

  const savoryCount = Math.max(0, totalRecipes - sweetCount);
  const sweetPct = totalRecipes > 0 ? Math.round((sweetCount / totalRecipes) * 100) : 0;
  const savoryPct = totalRecipes > 0 ? Math.max(0, 100 - sweetPct) : 0;
  const cookedPct = totalRecipes > 0 ? Math.round((cookedCount / totalRecipes) * 100) : 0;

  const platformSplit: FoodDnaStats["platformSplit"] = [
    {
      platform: "youtube",
      label: "YouTube",
      count: platformCounts.youtube,
      pct: totalRecipes > 0 ? Math.round((platformCounts.youtube / totalRecipes) * 100) : 0,
    },
    {
      platform: "instagram",
      label: "Instagram",
      count: platformCounts.instagram,
      pct: totalRecipes > 0 ? Math.round((platformCounts.instagram / totalRecipes) * 100) : 0,
    },
    {
      platform: "pinterest",
      label: "Pinterest",
      count: platformCounts.pinterest,
      pct: totalRecipes > 0 ? Math.round((platformCounts.pinterest / totalRecipes) * 100) : 0,
    },
  ];

  return {
    totalRecipes,
    cookedCount,
    savedOnlyCount: Math.max(0, totalRecipes - cookedCount),
    cookedPct,
    topCuisines,
    topIngredients,
    sweetCount,
    savoryCount,
    sweetPct,
    savoryPct,
    platformSplit,
  };
}

export interface MacroValues {
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g: number;
  sugar_g: number;
}

export interface ScaledNutritionBreakdown {
  perServing: MacroValues;
  scaledPortion: MacroValues;
  totalRecipe: MacroValues;
  baseServings: number;
  scaledServings: number;
  macroSplitPct: {
    proteinPct: number;
    carbsPct: number;
    fatPct: number;
  };
}

export function calculateScaledNutrition(
  nutrition: NutritionEstimate,
  scale = 1,
): ScaledNutritionBreakdown {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const baseServings = Math.max(1, Math.round(nutrition.servings || 2));
  const scaledServings = Math.max(0.5, Math.round(baseServings * safeScale * 10) / 10);

  const perServing: MacroValues = {
    calories: Math.max(0, Math.round(nutrition.calories)),
    protein_g: Math.max(0, Math.round(nutrition.protein_g)),
    carbs_g: Math.max(0, Math.round(nutrition.carbs_g)),
    fat_g: Math.max(0, Math.round(nutrition.fat_g)),
    fiber_g: Math.max(0, Math.round(nutrition.fiber_g ?? 0)),
    sugar_g: Math.max(0, Math.round(nutrition.sugar_g ?? 0)),
  };

  const scaleVals = (mult: number): MacroValues => ({
    calories: Math.round(perServing.calories * mult),
    protein_g: Math.round(perServing.protein_g * mult),
    carbs_g: Math.round(perServing.carbs_g * mult),
    fat_g: Math.round(perServing.fat_g * mult),
    fiber_g: Math.round(perServing.fiber_g * mult),
    sugar_g: Math.round(perServing.sugar_g * mult),
  });

  const proteinKcal = perServing.protein_g * 4;
  const carbsKcal = perServing.carbs_g * 4;
  const fatKcal = perServing.fat_g * 9;
  const totalMacroKcal = proteinKcal + carbsKcal + fatKcal;

  const proteinPct = totalMacroKcal > 0 ? Math.round((proteinKcal / totalMacroKcal) * 100) : 33;
  const carbsPct = totalMacroKcal > 0 ? Math.round((carbsKcal / totalMacroKcal) * 100) : 34;
  const fatPct = totalMacroKcal > 0 ? Math.max(0, 100 - proteinPct - carbsPct) : 33;

  return {
    perServing,
    scaledPortion: scaleVals(safeScale),
    totalRecipe: scaleVals(baseServings * safeScale),
    baseServings,
    scaledServings,
    macroSplitPct: {
      proteinPct,
      carbsPct,
      fatPct,
    },
  };
}

// ============================================================================
// 12. SMART RECIPE TAGS, TAG CLOUD & MULTI-TAG FILTER
// ============================================================================

export const SMART_TAG_PRESETS = [
  "Quick <15m",
  "One-Pan",
  "High-Protein",
  "Street Food",
  "Meal-Prep",
  "Spicy",
  "Kid-Friendly",
  "Comfort Food",
  "Air Fryer",
  "Vegetarian",
] as const;

export function deriveSmartRecipeTags(
  recipe: Recipe,
  metaOverride?: RecipeCompanionMeta,
): string[] {
  const meta = metaOverride ?? getResolvedRecipeMeta(recipe);
  const derived: string[] = [];

  const hay = [
    recipe.title,
    recipe.flavor_profile ?? "",
    ...recipe.cuisine,
    ...recipe.meal_type,
    ...recipe.dietary_tags,
    ...recipe.equipment,
    ...recipe.recipe_ingredients.map((i) => `${i.canonical_name} ${i.display_text}`),
  ]
    .join(" ")
    .toLowerCase();

  if (recipe.prep_time_minutes != null && recipe.prep_time_minutes <= 15) {
    derived.push("Quick <15m");
  }
  if (isLowCleanupRecipe(recipe)) {
    const label = getLowCleanupEffortLabel(recipe);
    derived.push(label === "Air Fryer" ? "Air Fryer" : "One-Pan");
  }
  if (matchesQuickMood(recipe, "high_protein", meta)) {
    derived.push("High-Protein");
  }
  if (matchesQuickMood(recipe, "street_food_desis", meta)) {
    derived.push("Street Food");
  }
  if (
    /\b(spicy|chili|chilli|sriracha|gochujang|jalapeno|fiery|cayenne|masala|pepper)\b/.test(hay)
  ) {
    derived.push("Spicy");
  }
  if (/\b(meal[\s-]?prep|make[\s-]?ahead|batch|leftover|freezer)\b/.test(hay)) {
    derived.push("Meal-Prep");
  }
  if (
    recipe.dietary_tags.some((t) => /vegetarian/i.test(t)) ||
    (/\b(paneer|tofu|cheese|pasta|potato|lentil|dal)\b/.test(hay) &&
      !/\b(chicken|beef|pork|salmon|shrimp|fish|tuna|bacon|turkey)\b/.test(hay))
  ) {
    derived.push("Vegetarian");
  }
  if (
    recipe.meal_type.some((m) => /dessert|breakfast|snack/i.test(m)) &&
    !/\b(spicy|chili|fiery|numbing)\b/.test(hay)
  ) {
    derived.push("Kid-Friendly");
  }

  return normalizeSmartTags(derived).slice(0, 6);
}

export function getRecipeSmartTags(recipe: Recipe, metaOverride?: RecipeCompanionMeta): string[] {
  const meta = metaOverride ?? getResolvedRecipeMeta(recipe);
  if (meta.tags !== undefined) {
    return normalizeSmartTags(meta.tags);
  }
  return deriveSmartRecipeTags(recipe, meta);
}

export function buildVaultTagCloud(recipes: Recipe[]): Array<{ tag: string; count: number }> {
  const counts = new Map<string, { label: string; count: number }>();

  for (const r of recipes) {
    const tags = getRecipeSmartTags(r);
    const seenForRecipe = new Set<string>();
    for (const tag of tags) {
      const key = tag.toLowerCase();
      if (seenForRecipe.has(key)) continue;
      seenForRecipe.add(key);
      const existing = counts.get(key);
      if (existing) {
        existing.count++;
      } else {
        counts.set(key, { label: tag, count: 1 });
      }
    }
  }

  return Array.from(counts.values())
    .map((entry) => ({ tag: entry.label, count: entry.count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

export function recipeMatchesSelectedTags(
  recipe: Recipe,
  selectedTags: string[],
  metaOverride?: RecipeCompanionMeta,
): boolean {
  if (selectedTags.length === 0) return true;
  const recipeTagKeys = new Set(
    getRecipeSmartTags(recipe, metaOverride).map((t) => t.toLowerCase()),
  );
  return selectedTags.every((t) => recipeTagKeys.has(t.toLowerCase()));
}
