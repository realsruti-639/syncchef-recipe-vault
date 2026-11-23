export interface NutritionEstimate {
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  servings: number;
}

export interface CookingJournal {
  cooked: boolean;
  rating: number | null;
  notes: string;
  updatedAt: string;
}

export interface RecipeCompanionMeta {
  nutrition?: NutritionEstimate;
  journal?: CookingJournal;
  mustTry?: boolean;
}

const META_REGEX = /\n*<!--syncchef-meta:([\s\S]*?)-->\s*$/;
const LOCAL_META_KEY = "syncchef_companion_meta_v1";
export const META_CHANGE_EVENT = "syncchef:companion-meta-updated";

export function stripRecipeMeta(rawText: string | null | undefined): string {
  if (!rawText) return "";
  return rawText.replace(META_REGEX, "").trim();
}

export function parseRecipeMeta(rawText: string | null | undefined): RecipeCompanionMeta {
  if (!rawText) return {};
  const match = rawText.match(META_REGEX);
  if (!match?.[1]) return {};
  try {
    const parsed = JSON.parse(match[1]) as RecipeCompanionMeta;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function encodeRecipeMeta(
  rawText: string | null | undefined,
  meta: RecipeCompanionMeta,
): string {
  const cleanBody = stripRecipeMeta(rawText);
  const payload = JSON.stringify(meta);
  return cleanBody
    ? `${cleanBody}\n\n<!--syncchef-meta:${payload}-->`
    : `<!--syncchef-meta:${payload}-->`;
}

export function readLocalCompanionMetaMap(): Record<string, RecipeCompanionMeta> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(LOCAL_META_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, RecipeCompanionMeta>)
      : {};
  } catch {
    return {};
  }
}

export function writeLocalCompanionMeta(recipeId: string, meta: RecipeCompanionMeta) {
  if (typeof window === "undefined") return;
  try {
    const map = readLocalCompanionMetaMap();
    map[recipeId] = meta;
    window.localStorage.setItem(LOCAL_META_KEY, JSON.stringify(map));
    window.dispatchEvent(new CustomEvent(META_CHANGE_EVENT));
  } catch {
    // ignore storage errors
  }
}

export function getResolvedRecipeMeta(recipe: {
  id: string;
  raw_text?: string | null;
}): RecipeCompanionMeta {
  const fromDb = parseRecipeMeta(recipe.raw_text);
  const localMap = readLocalCompanionMetaMap();
  const fromLocal = localMap[recipe.id];
  if (!fromLocal) return fromDb;
  const nutrition = fromLocal.nutrition ?? fromDb.nutrition;
  const journal = fromLocal.journal ?? fromDb.journal;
  const mustTry = fromLocal.mustTry ?? fromDb.mustTry;
  return {
    ...(nutrition ? { nutrition } : {}),
    ...(journal ? { journal } : {}),
    ...(mustTry !== undefined ? { mustTry } : {}),
  };
}
