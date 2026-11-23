import { getResolvedRecipeMeta, stripRecipeMeta, type RecipeCompanionMeta } from "./companion-meta";
import type { Ingredient, Recipe } from "./recipes";
import { areSocialUrlsEquivalent } from "./import-parsers";

// ============================================================================
// 1. "WHAT'S IN MY FRIDGE?" PANTRY MATCHER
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

export interface PantryMatchResult {
  recipe: Recipe;
  matchPercent: number;
  matchedCount: number;
  totalIngredients: number;
  matchedIngredients: string[];
  missingIngredients: string[];
}

function normalizeIngredientToken(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.endsWith("oes") && cleaned.length > 4) return cleaned.slice(0, -2);
  if (cleaned.endsWith("ies") && cleaned.length > 4) return `${cleaned.slice(0, -3)}y`;
  if (cleaned.endsWith("s") && !cleaned.endsWith("ss") && cleaned.length > 3) {
    return cleaned.slice(0, -1);
  }
  return cleaned;
}

function ingredientMatchesPantry(
  canonicalName: string,
  displayText: string,
  pantryTokens: string[],
): boolean {
  const normCanonical = normalizeIngredientToken(canonicalName);
  const normDisplay = normalizeIngredientToken(displayText);
  return pantryTokens.some((token) => {
    if (!token) return false;
    return (
      normCanonical === token ||
      normCanonical.includes(token) ||
      token.includes(normCanonical) ||
      normDisplay.includes(token)
    );
  });
}

export function scoreRecipesByPantry(
  recipes: Recipe[],
  pantryItems: string[],
): PantryMatchResult[] {
  const pantryTokens = Array.from(
    new Set(pantryItems.map(normalizeIngredientToken).filter((t) => t.length > 1)),
  );

  const scored = recipes.map((recipe) => {
    const ings = recipe.recipe_ingredients ?? [];
    if (ings.length === 0) {
      return {
        recipe,
        matchPercent: 0,
        matchedCount: 0,
        totalIngredients: 0,
        matchedIngredients: [],
        missingIngredients: [],
      };
    }

    const matchedIngredients: string[] = [];
    const missingIngredients: string[] = [];

    for (const ing of ings) {
      if (ingredientMatchesPantry(ing.canonical_name, ing.display_text, pantryTokens)) {
        matchedIngredients.push(ing.canonical_name);
      } else {
        missingIngredients.push(ing.canonical_name);
      }
    }

    const matchPercent = Math.round((matchedIngredients.length / ings.length) * 100);
    return {
      recipe,
      matchPercent,
      matchedCount: matchedIngredients.length,
      totalIngredients: ings.length,
      matchedIngredients,
      missingIngredients,
    };
  });

  return scored.sort((a, b) => {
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

export function needsRecipeReview(recipe: Recipe): boolean {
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
  "must_try" | "under_15" | "street_food_desis" | "high_protein" | "sweet_cravings";

export interface QuickMoodOption {
  id: QuickMoodId;
  label: string;
}

export const QUICK_MOODS: QuickMoodOption[] = [
  { id: "must_try", label: "🔥 Must-Try Queue" },
  { id: "under_15", label: "⚡ Under 15 Mins" },
  { id: "street_food_desis", label: "🇮🇳 Street Food & Desis" },
  { id: "high_protein", label: "💪 High-Protein" },
  { id: "sweet_cravings", label: "🍰 Sweet Cravings" },
];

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
      return {
        id: r.id,
        title: r.title,
        platform: r.platform,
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
