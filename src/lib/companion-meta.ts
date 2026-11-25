export interface NutritionEstimate {
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g?: number | undefined;
  sugar_g?: number | undefined;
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
  creatorName?: string;
  tags?: string[];
  aiTagged?: boolean;
  quickLinkNeedsCaption?: boolean;
  quickLinkReason?: string;
}

const META_REGEX = /\n*<!--syncchef-meta:([\s\S]*?)-->\s*$/;
const LOCAL_META_KEY = "syncchef_companion_meta_v1";
export const META_CHANGE_EVENT = "syncchef:companion-meta-updated";

export function formatInstagramCollectionTag(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/\brecipes?\b/gi, "")
    .replace(/\busing\b/gi, "")
    .replace(/\bsaved\b/gi, "")
    .replace(/\s*&\s*/g, " & ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || cleaned.length < 2 || cleaned.length > 40) return null;
  if (/^(none|n\/a|uncategorized|collection|dict|media)$/i.test(cleaned)) return null;
  return cleaned.replace(
    /(^|[\s-/])([a-z])/g,
    (_, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`,
  );
}

export function normalizeSmartTag(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/^#+/, "").replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned.length < 2 || cleaned.length > 36) return null;
  if (/^(recipe|food|misc|none|n\/a|uncategorized)$/i.test(cleaned)) return null;
  // Capitalize leading letter of words while preserving special formats like "Quick <15m" or "1-Pan"
  return cleaned.replace(
    /(^|[\s-/])([a-z])/g,
    (_, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`,
  );
}

export function normalizeSmartTags(tags: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const cleaned = normalizeSmartTag(raw);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= 16) break;
  }
  return out;
}

export function normalizeCreatorName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/\s*\|\s*Pinterest.*$/i, "")
    .replace(/\s*-\s*YouTube$/i, "")
    .replace(/\s+on Instagram$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || cleaned.length < 2 || cleaned.length > 80) return null;
  if (/^(instagram|youtube|pinterest|unknown|anonymous|none|n\/a)$/i.test(cleaned)) {
    return null;
  }
  return cleaned;
}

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
  const creatorName = normalizeCreatorName(fromLocal.creatorName ?? fromDb.creatorName);
  const tags = fromLocal.tags ?? fromDb.tags;
  const aiTagged = fromLocal.aiTagged ?? fromDb.aiTagged;
  const quickLinkNeedsCaption = fromLocal.quickLinkNeedsCaption ?? fromDb.quickLinkNeedsCaption;
  const quickLinkReason = fromLocal.quickLinkReason ?? fromDb.quickLinkReason;
  return {
    ...(nutrition ? { nutrition } : {}),
    ...(journal ? { journal } : {}),
    ...(mustTry !== undefined ? { mustTry } : {}),
    ...(creatorName ? { creatorName } : {}),
    ...(tags !== undefined ? { tags: normalizeSmartTags(tags) } : {}),
    ...(aiTagged !== undefined ? { aiTagged } : {}),
    ...(quickLinkNeedsCaption !== undefined ? { quickLinkNeedsCaption } : {}),
    ...(quickLinkReason ? { quickLinkReason } : {}),
  };
}

export function getRecipeCreatorName(recipe: {
  id: string;
  raw_text?: string | null;
}): string | null {
  const meta = getResolvedRecipeMeta(recipe);
  const direct = normalizeCreatorName(meta.creatorName);
  if (direct) return direct;

  const cleanBody = stripRecipeMeta(recipe.raw_text);
  if (!cleanBody) return null;

  const creatorLineMatch = cleanBody.match(/(?:^|\n)(?:Creator|Channel|Author)\s*:\s*([^\n]+)/i);
  if (creatorLineMatch?.[1]) {
    const parsed = normalizeCreatorName(creatorLineMatch[1]);
    if (parsed) return parsed;
  }

  const igTitleMatch = cleanBody.match(
    /([A-Za-z0-9._\s]{2,40})\s*\((@[A-Za-z0-9._]{2,35})\)\s+on Instagram/i,
  );
  if (igTitleMatch?.[2]) {
    return igTitleMatch[2].trim();
  }

  const igHandleMatch = cleanBody.match(/(@[A-Za-z0-9._]{2,32})\s+on Instagram/i);
  if (igHandleMatch?.[1]) {
    return igHandleMatch[1].trim();
  }

  return null;
}
