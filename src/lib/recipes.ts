import { queryOptions } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import {
  encodeRecipeMeta,
  formatInstagramCollectionTag,
  getRecipeCreatorName,
  getResolvedRecipeMeta,
  META_CHANGE_EVENT,
  normalizeCreatorName,
  normalizeSmartTags,
  parseRecipeMeta,
  stripRecipeMeta,
  writeLocalCompanionMeta,
  type CookingJournal,
  type NutritionEstimate,
  type RecipeCompanionMeta,
} from "./companion-meta";
import {
  applyOfflineOverlayToRecipes,
  cacheRecipesOffline,
  enqueueOfflineAction,
  isBrowserOnline,
  isNetworkError,
  readOfflineActionQueue,
  readOfflineRecipeById,
  readOfflineRecipesSnapshot,
  removeRecipeFromOfflineCache,
  upsertRecipeOfflineCache,
  warmOfflineThumbnailCache,
} from "./offline-store";
import { expandTextWithRegionalSynonyms } from "./pantry-staples";

export type Ingredient = Tables<"recipe_ingredients">;
export type Recipe = Tables<"recipes"> & { recipe_ingredients: Ingredient[] };
export type Platform = "instagram" | "youtube" | "pinterest";

export const PLATFORM_LABEL: Record<string, string> = {
  instagram: "Instagram",
  youtube: "YouTube",
  pinterest: "Pinterest",
};

export function detectPlatform(url: string): Platform | null {
  const u = url.toLowerCase();
  if (u.includes("instagram.com")) return "instagram";
  if (u.includes("youtube.com") || u.includes("youtu.be")) return "youtube";
  if (u.includes("pinterest.") || u.includes("pin.it")) return "pinterest";
  return null;
}

/** Keyword search across title, cuisine, smart tags, flavor, ingredients and regional synonyms. */
export function matchesQuery(r: Recipe, query: string): boolean {
  const expandedQuery = expandTextWithRegionalSynonyms(query);
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP.has(w));
  if (!words.length) return true;
  const creatorName = getRecipeCreatorName(r);
  const meta = getResolvedRecipeMeta(r);
  const baseHay = [
    r.title,
    creatorName ?? "",
    r.flavor_profile,
    r.difficulty,
    r.raw_text,
    ...r.cuisine,
    ...r.meal_type,
    ...r.dietary_tags,
    ...(meta.tags ?? []),
    ...r.equipment,
    ...r.recipe_ingredients.flatMap((i) => [i.canonical_name, i.display_text]),
  ]
    .filter(Boolean)
    .join(" ");
  const hay = expandTextWithRegionalSynonyms(baseHay);
  return (
    words.every((w) => hay.includes(w) || hay.includes(w.replace(/s$/, ""))) ||
    (expandedQuery !== query.toLowerCase() &&
      expandedQuery
        .split(/\s+/)
        .some((syn) => syn.length > 3 && !STOP.has(syn) && baseHay.toLowerCase().includes(syn)))
  );
}
const STOP = new Set([
  "with",
  "and",
  "the",
  "for",
  "something",
  "what",
  "can",
  "make",
  "i",
  "me",
  "a",
  "an",
  "some",
  "recipe",
  "recipes",
  "dish",
  "using",
  "have",
  "to",
  "of",
  "my",
]);

export const recipesQuery = queryOptions({
  queryKey: ["recipes"],
  queryFn: async () => {
    if (typeof window !== "undefined" && !isBrowserOnline()) {
      const cached = await readOfflineRecipesSnapshot();
      return cached;
    }
    try {
      const { data, error } = await supabase
        .from("recipes")
        .select("*, recipe_ingredients(*)")
        .order("created_at", { ascending: false });
      if (error) throw error;
      const fetched = (data ?? []) as Recipe[];
      if (typeof window !== "undefined") {
        await cacheRecipesOffline(fetched);
        void warmOfflineThumbnailCache(fetched);
        const queue = await readOfflineActionQueue();
        return applyOfflineOverlayToRecipes(fetched, queue);
      }
      return fetched;
    } catch (err) {
      if (typeof window !== "undefined" && isNetworkError(err)) {
        return readOfflineRecipesSnapshot();
      }
      throw err;
    }
  },
});

export const recipeQuery = (id: string) =>
  queryOptions({
    queryKey: ["recipes", id],
    queryFn: async () => {
      if (typeof window !== "undefined" && id.startsWith("offline-")) {
        return readOfflineRecipeById(id);
      }
      if (typeof window !== "undefined" && !isBrowserOnline()) {
        return readOfflineRecipeById(id);
      }
      try {
        const { data, error } = await supabase
          .from("recipes")
          .select("*, recipe_ingredients(*)")
          .eq("id", id)
          .maybeSingle();
        if (error) throw error;
        const resolved = data as Recipe | null;
        if (resolved && typeof window !== "undefined") {
          await upsertRecipeOfflineCache(resolved);
          const queue = await readOfflineActionQueue();
          const overlaid = applyOfflineOverlayToRecipes([resolved], queue);
          return overlaid[0] ?? resolved;
        }
        return resolved;
      } catch (err) {
        if (typeof window !== "undefined" && isNetworkError(err)) {
          return readOfflineRecipeById(id);
        }
        throw err;
      }
    },
  });

export interface SaveRecipeInput {
  title: string;
  platform: Platform;
  source_url: string;
  thumbnail_url: string | null;
  cuisine: string[];
  meal_type: string[];
  prep_time_minutes: number;
  difficulty: string;
  equipment: string[];
  dietary_tags: string[];
  instructions: string[];
  flavor_profile: string;
  raw_text: string;
  ingredients: Array<{
    canonical_name: string;
    display_text: string;
    category: string;
  }>;
  sync_status?: string | undefined;
}

export function buildQuickLinkNeedsCaptionInput(params: {
  url: string;
  platform: Platform;
  hintTitle?: string | undefined;
  collectionTag?: string | undefined;
  creatorName?: string | undefined;
  thumbnailUrl?: string | null | undefined;
  failureReason?: string | undefined;
}): SaveRecipeInput {
  const igMatch = params.url.match(/instagram\.com\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/i);
  const shortcode = igMatch?.[1] ?? null;
  const formattedCollection = formatInstagramCollectionTag(params.collectionTag);
  const creator = normalizeCreatorName(params.creatorName);
  const cleanReason = params.failureReason?.trim().slice(0, 220) || undefined;

  const trimmedHint = params.hintTitle?.trim() ?? "";
  const cleanHint =
    trimmedHint &&
    !/^https?:\/\//i.test(trimmedHint) &&
    !/^(?:instagram(?:\s+reel|\s+post|\s+recipe)?|media|collection|saved|reel|post|video|photo)$/i.test(
      trimmedHint,
    ) &&
    trimmedHint.length > 2
      ? trimmedHint
      : null;

  const title = cleanHint
    ? cleanHint
    : params.platform === "instagram"
      ? formattedCollection && shortcode
        ? `Instagram Recipe (${formattedCollection} • ${shortcode})`
        : formattedCollection
          ? `Instagram Recipe (${formattedCollection})`
          : shortcode
            ? `Instagram Recipe (${shortcode})`
            : creator
              ? `Instagram Recipe (${creator})`
              : "Instagram Recipe"
      : `${PLATFORM_LABEL[params.platform] ?? "Social"} Quick Link`;

  const tags: string[] = [];
  if (formattedCollection) {
    tags.push(formattedCollection);
  }
  for (const extra of normalizeSmartTags(["Needs Caption"])) {
    if (!tags.some((t) => t.toLowerCase() === extra.toLowerCase())) {
      tags.push(extra);
    }
  }

  const rawBody = [
    `Source URL: ${params.url}`,
    ...(creator ? [`Creator: ${creator}`] : []),
    ...(params.collectionTag ? [`Saved Collection: ${params.collectionTag}`] : []),
    "Status: Saved as Quick Link (Needs Caption) — open on Instagram or paste caption/screenshot.",
    ...(cleanReason ? [`Reason: ${cleanReason}`] : []),
  ].join("\n");

  const meta: RecipeCompanionMeta = {
    ...(creator ? { creatorName: creator } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    quickLinkNeedsCaption: true,
    ...(cleanReason ? { quickLinkReason: cleanReason } : {}),
  };

  return {
    title,
    platform: params.platform,
    source_url: params.url,
    thumbnail_url: params.thumbnailUrl ?? null,
    cuisine: formattedCollection ? [formattedCollection] : ["Quick Link"],
    meal_type: [],
    prep_time_minutes: 0,
    difficulty: "Easy",
    equipment: [],
    dietary_tags: [],
    instructions: [],
    flavor_profile:
      "Quick Link / Needs Caption — Open on Instagram or paste caption/screenshot to extract recipe.",
    raw_text: encodeRecipeMeta(rawBody, meta),
    ingredients: [],
    sync_status: "quick_link",
  };
}

export function buildPendingImportRecipeInput(params: {
  url: string;
  platform: Platform;
  hintTitle?: string | undefined;
  collectionTag?: string | undefined;
}): SaveRecipeInput {
  const igMatch = params.url.match(/instagram\.com\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/i);
  const shortcode = igMatch?.[1] ?? null;
  const formattedCollection = formatInstagramCollectionTag(params.collectionTag);

  const trimmedHint = params.hintTitle?.trim() ?? "";
  const cleanHint =
    trimmedHint &&
    !/^https?:\/\//i.test(trimmedHint) &&
    !/^(?:instagram(?:\s+reel|\s+post|\s+recipe)?|media|collection|saved|reel|post|video|photo)$/i.test(
      trimmedHint,
    ) &&
    trimmedHint.length > 2
      ? trimmedHint
      : null;

  const title = cleanHint
    ? cleanHint
    : params.platform === "instagram"
      ? formattedCollection && shortcode
        ? `Instagram Recipe (${formattedCollection} • ${shortcode})`
        : formattedCollection
          ? `Instagram Recipe (${formattedCollection})`
          : shortcode
            ? `Instagram Recipe (${shortcode})`
            : "Instagram Recipe"
      : `${PLATFORM_LABEL[params.platform] ?? "Social"} Recipe (Queued)`;

  const tags: string[] = formattedCollection ? [formattedCollection] : [];
  const rawBody = [
    `Source URL: ${params.url}`,
    ...(params.collectionTag ? [`Saved Collection: ${params.collectionTag}`] : []),
    "Status: Queued for automated recipe extraction.",
  ].join("\n");

  const meta: RecipeCompanionMeta = tags.length > 0 ? { tags } : {};

  return {
    title,
    platform: params.platform,
    source_url: params.url,
    thumbnail_url: null,
    cuisine: formattedCollection ? [formattedCollection] : [],
    meal_type: [],
    prep_time_minutes: 0,
    difficulty: "Easy",
    equipment: [],
    dietary_tags: [],
    instructions: [],
    flavor_profile: "Queued for recipe extraction…",
    raw_text: Object.keys(meta).length > 0 ? encodeRecipeMeta(rawBody, meta) : rawBody,
    ingredients: [],
    sync_status: "pending",
  };
}

function buildOfflineCreatedRecipe(tempId: string, input: SaveRecipeInput): Recipe {
  return {
    id: tempId,
    user_id: null,
    created_at: new Date().toISOString(),
    source_url: input.source_url,
    platform: input.platform,
    title: input.title,
    thumbnail_url: input.thumbnail_url,
    cuisine: input.cuisine,
    meal_type: input.meal_type,
    prep_time_minutes: input.prep_time_minutes,
    difficulty: input.difficulty,
    equipment: input.equipment,
    dietary_tags: input.dietary_tags,
    instructions: input.instructions,
    flavor_profile: input.flavor_profile,
    raw_text: input.raw_text,
    sync_status: "pending_offline",
    recipe_ingredients: input.ingredients.map((ing, idx) => ({
      id: `${tempId}-ing-${idx}`,
      recipe_id: tempId,
      canonical_name: ing.canonical_name.toLowerCase().trim(),
      display_text: ing.display_text.trim(),
      category: ing.category || null,
    })),
  };
}

export async function saveExtractedRecipe(input: SaveRecipeInput): Promise<Recipe> {
  if (typeof window !== "undefined" && !isBrowserOnline()) {
    const tempId = `offline-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const offlineRecipe = buildOfflineCreatedRecipe(tempId, input);
    await enqueueOfflineAction({
      id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt: new Date().toISOString(),
      type: "create_recipe",
      tempId,
      input,
    });
    await upsertRecipeOfflineCache(offlineRecipe);
    return offlineRecipe;
  }

  try {
    const { data: u } = await supabase.auth.getUser();
    const { data: inserted, error } = await supabase
      .from("recipes")
      .insert({
        user_id: u.user?.id ?? null,
        source_url: input.source_url,
        platform: input.platform,
        title: input.title,
        thumbnail_url: input.thumbnail_url,
        cuisine: input.cuisine,
        meal_type: input.meal_type,
        prep_time_minutes: input.prep_time_minutes,
        difficulty: input.difficulty,
        equipment: input.equipment,
        dietary_tags: input.dietary_tags,
        instructions: input.instructions,
        flavor_profile: input.flavor_profile,
        raw_text: input.raw_text,
        sync_status: input.sync_status ?? "synced",
      })
      .select()
      .single();

    if (error || !inserted) {
      throw new Error(error?.message ?? "Failed to save recipe");
    }

    let savedIngredients: Ingredient[] = [];
    if (input.ingredients.length > 0) {
      const ingredientRows = input.ingredients.map((ing) => ({
        recipe_id: inserted.id,
        canonical_name: ing.canonical_name.toLowerCase().trim(),
        display_text: ing.display_text.trim(),
        category: ing.category || null,
      }));
      const { data: ingData, error: ingError } = await supabase
        .from("recipe_ingredients")
        .insert(ingredientRows)
        .select();
      if (ingError) {
        throw new Error(ingError.message);
      }
      if (Array.isArray(ingData)) {
        savedIngredients = ingData as Ingredient[];
      }
    }

    const fullRecipe: Recipe = {
      ...inserted,
      recipe_ingredients: savedIngredients,
    };
    if (typeof window !== "undefined") {
      await upsertRecipeOfflineCache(fullRecipe);
    }
    return fullRecipe;
  } catch (err) {
    if (typeof window !== "undefined" && isNetworkError(err)) {
      const tempId = `offline-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const offlineRecipe = buildOfflineCreatedRecipe(tempId, input);
      await enqueueOfflineAction({
        id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toISOString(),
        type: "create_recipe",
        tempId,
        input,
      });
      await upsertRecipeOfflineCache(offlineRecipe);
      return offlineRecipe;
    }
    throw err;
  }
}

export async function savePendingRecipesBatch(inputs: SaveRecipeInput[]): Promise<Recipe[]> {
  if (inputs.length === 0) return [];

  if (typeof window !== "undefined" && !isBrowserOnline()) {
    const offlineList: Recipe[] = [];
    for (let i = 0; i < inputs.length; i++) {
      const input = inputs[i]!;
      const tempId = `offline-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`;
      const offlineRecipe: Recipe = {
        ...buildOfflineCreatedRecipe(tempId, input),
        sync_status: "pending",
      };
      await upsertRecipeOfflineCache(offlineRecipe);
      offlineList.push(offlineRecipe);
    }
    return offlineList;
  }

  const { data: u } = await supabase.auth.getUser();
  const userId = u.user?.id ?? null;
  const created: Recipe[] = [];
  const CHUNK_SIZE = 50;

  for (let i = 0; i < inputs.length; i += CHUNK_SIZE) {
    const chunk = inputs.slice(i, i + CHUNK_SIZE);
    const rowsToInsert = chunk.map((input) => ({
      user_id: userId,
      source_url: input.source_url,
      platform: input.platform,
      title: input.title,
      thumbnail_url: input.thumbnail_url,
      cuisine: input.cuisine,
      meal_type: input.meal_type,
      prep_time_minutes: input.prep_time_minutes,
      difficulty: input.difficulty,
      equipment: input.equipment,
      dietary_tags: input.dietary_tags,
      instructions: input.instructions,
      flavor_profile: input.flavor_profile,
      raw_text: input.raw_text,
      sync_status: "pending",
    }));

    const { data: insertedRows, error } = await supabase
      .from("recipes")
      .insert(rowsToInsert)
      .select();

    if (error || !insertedRows) {
      throw new Error(error?.message ?? "Failed to queue pending recipes in vault");
    }

    for (const row of insertedRows) {
      const full: Recipe = {
        ...row,
        recipe_ingredients: [],
      };
      if (typeof window !== "undefined") {
        await upsertRecipeOfflineCache(full);
      }
      created.push(full);
    }
  }

  return created;
}

export async function markRecipeErrorStatus(
  existing: Recipe,
  errorMessage: string,
): Promise<Recipe> {
  const cleanReason = errorMessage.trim().slice(0, 220) || "Extraction failed";
  const currentMeta = getResolvedRecipeMeta(existing);
  const nextMeta: RecipeCompanionMeta = {
    ...currentMeta,
    quickLinkReason: cleanReason,
  };
  writeLocalCompanionMeta(existing.id, nextMeta);
  const body = `Source URL: ${existing.source_url}\nStatus: Extraction failed\nReason: ${cleanReason}`;
  const encodedRawText = encodeRecipeMeta(body, nextMeta);

  if (existing.id.startsWith("offline-") || (typeof window !== "undefined" && !isBrowserOnline())) {
    const updatedLocal: Recipe = {
      ...existing,
      sync_status: "error",
      flavor_profile: cleanReason,
      raw_text: encodedRawText,
    };
    if (typeof window !== "undefined") {
      await upsertRecipeOfflineCache(updatedLocal);
    }
    return updatedLocal;
  }

  const { data: updated, error } = await supabase
    .from("recipes")
    .update({
      sync_status: "error",
      flavor_profile: cleanReason,
      raw_text: encodedRawText,
    })
    .eq("id", existing.id)
    .select()
    .maybeSingle();

  if (error || !updated) {
    const fallback: Recipe = {
      ...existing,
      sync_status: "error",
      flavor_profile: cleanReason,
      raw_text: encodedRawText,
    };
    if (typeof window !== "undefined") {
      await upsertRecipeOfflineCache(fallback);
    }
    return fallback;
  }

  const finalRecipe: Recipe = {
    ...updated,
    recipe_ingredients: existing.recipe_ingredients,
  };
  if (typeof window !== "undefined") {
    await upsertRecipeOfflineCache(finalRecipe);
  }
  return finalRecipe;
}

export async function mergeExtractedRecipe(
  existing: Recipe,
  incoming: SaveRecipeInput,
): Promise<Recipe> {
  const uniqueMerge = (a: string[], b: string[]) =>
    Array.from(new Set([...a, ...b].map((s) => s.trim()).filter(Boolean)));

  const existingSteps = Array.isArray(existing.instructions)
    ? (existing.instructions as unknown[]).map(String)
    : [];
  const mergedInstructions =
    incoming.instructions.length > existingSteps.length ? incoming.instructions : existingSteps;

  const existingMeta = parseRecipeMeta(existing.raw_text);
  const incomingMeta = parseRecipeMeta(incoming.raw_text);
  const mergedCreator = normalizeCreatorName(existingMeta.creatorName ?? incomingMeta.creatorName);
  const mergedNutrition = existingMeta.nutrition ?? incomingMeta.nutrition;
  const mergedTags = normalizeSmartTags([
    ...(existingMeta.tags ?? []),
    ...(incomingMeta.tags ?? []),
  ]);
  const mergedAiTagged = existingMeta.aiTagged ?? incomingMeta.aiTagged;
  const mergedCompanion: RecipeCompanionMeta = {
    ...(mergedNutrition ? { nutrition: mergedNutrition } : {}),
    ...(existingMeta.journal ? { journal: existingMeta.journal } : {}),
    ...(existingMeta.mustTry !== undefined ? { mustTry: existingMeta.mustTry } : {}),
    ...(mergedCreator ? { creatorName: mergedCreator } : {}),
    ...(mergedTags.length > 0 ? { tags: mergedTags } : {}),
    ...(mergedAiTagged !== undefined ? { aiTagged: mergedAiTagged } : {}),
  };
  const mergedBody = [existing.raw_text, incoming.raw_text]
    .filter((t): t is string => Boolean(t && t.trim()))
    .join("\n\n---\n\n");
  const mergedRawText =
    Object.keys(mergedCompanion).length > 0
      ? encodeRecipeMeta(mergedBody, mergedCompanion)
      : mergedBody;

  const { data: updated, error } = await supabase
    .from("recipes")
    .update({
      thumbnail_url: existing.thumbnail_url || incoming.thumbnail_url,
      cuisine: uniqueMerge(existing.cuisine, incoming.cuisine),
      meal_type: uniqueMerge(existing.meal_type, incoming.meal_type),
      equipment: uniqueMerge(existing.equipment, incoming.equipment),
      dietary_tags: uniqueMerge(existing.dietary_tags, incoming.dietary_tags),
      prep_time_minutes: existing.prep_time_minutes ?? incoming.prep_time_minutes,
      difficulty: existing.difficulty ?? incoming.difficulty,
      flavor_profile: existing.flavor_profile || incoming.flavor_profile,
      instructions: mergedInstructions,
      raw_text: mergedRawText || null,
      sync_status: "synced",
    })
    .eq("id", existing.id)
    .select()
    .single();

  if (error || !updated) {
    throw new Error(error?.message ?? "Failed to merge duplicate recipe");
  }

  const existingCanonical = new Set(
    existing.recipe_ingredients.map((i) => i.canonical_name.toLowerCase().trim()),
  );
  const newIngredients = incoming.ingredients.filter(
    (ing) => !existingCanonical.has(ing.canonical_name.toLowerCase().trim()),
  );

  let insertedIngredients: Ingredient[] = [];
  if (newIngredients.length > 0) {
    const { data: ingData, error: ingError } = await supabase
      .from("recipe_ingredients")
      .insert(
        newIngredients.map((ing) => ({
          recipe_id: existing.id,
          canonical_name: ing.canonical_name.toLowerCase().trim(),
          display_text: ing.display_text.trim(),
          category: ing.category || null,
        })),
      )
      .select();
    if (ingError) throw new Error(ingError.message);
    if (Array.isArray(ingData)) insertedIngredients = ingData as Ingredient[];
  }

  const mergedRecipe: Recipe = {
    ...updated,
    recipe_ingredients: [...existing.recipe_ingredients, ...insertedIngredients],
  };
  if (typeof window !== "undefined") {
    await upsertRecipeOfflineCache(mergedRecipe);
  }
  return mergedRecipe;
}

export async function saveRecipeCompanionMeta(
  recipe: Recipe,
  patch: Partial<RecipeCompanionMeta>,
): Promise<RecipeCompanionMeta> {
  const current = getResolvedRecipeMeta(recipe);
  const next: RecipeCompanionMeta = {
    ...current,
    ...patch,
  };
  writeLocalCompanionMeta(recipe.id, next);

  const encodedRawText = encodeRecipeMeta(recipe.raw_text, next);
  if (typeof window !== "undefined") {
    await upsertRecipeOfflineCache({ ...recipe, raw_text: encodedRawText });
  }

  if (typeof window !== "undefined" && !isBrowserOnline()) {
    await enqueueOfflineAction({
      id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt: new Date().toISOString(),
      type: "save_companion_meta",
      recipeId: recipe.id,
      encodedRawText,
      meta: next,
    });
    return next;
  }

  try {
    const { error } = await supabase
      .from("recipes")
      .update({ raw_text: encodedRawText })
      .eq("id", recipe.id)
      .select()
      .maybeSingle();
    if (error && isNetworkError(error)) {
      await enqueueOfflineAction({
        id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toISOString(),
        type: "save_companion_meta",
        recipeId: recipe.id,
        encodedRawText,
        meta: next,
      });
    }
  } catch (err) {
    if (typeof window !== "undefined" && isNetworkError(err)) {
      await enqueueOfflineAction({
        id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toISOString(),
        type: "save_companion_meta",
        recipeId: recipe.id,
        encodedRawText,
        meta: next,
      });
    }
    // Shared sample recipes (user_id IS NULL) are read-only in live Supabase RLS; local mirror persists them cleanly
  }

  return next;
}

export async function saveRecipeTags(
  recipe: Recipe,
  tags: string[],
  options?: { aiTagged?: boolean },
): Promise<RecipeCompanionMeta> {
  const normalized = normalizeSmartTags(tags);
  return saveRecipeCompanionMeta(recipe, {
    tags: normalized,
    ...(options?.aiTagged !== undefined ? { aiTagged: options.aiTagged } : {}),
  });
}

export async function saveRecipeJournal(
  recipe: Recipe,
  journal: CookingJournal,
): Promise<RecipeCompanionMeta> {
  return saveRecipeCompanionMeta(recipe, { journal });
}

export async function saveRecipeNutrition(
  recipe: Recipe,
  nutrition: NutritionEstimate,
): Promise<RecipeCompanionMeta> {
  return saveRecipeCompanionMeta(recipe, { nutrition });
}

export async function saveRecipeMustTry(
  recipe: Recipe,
  mustTry: boolean,
): Promise<RecipeCompanionMeta> {
  return saveRecipeCompanionMeta(recipe, { mustTry });
}

export async function saveRecipeCreatorName(
  recipe: Recipe,
  creatorName: string | null,
): Promise<RecipeCompanionMeta> {
  const cleaned = normalizeCreatorName(creatorName);
  const current = getResolvedRecipeMeta(recipe);
  const next: RecipeCompanionMeta = { ...current };
  if (cleaned) {
    next.creatorName = cleaned;
  } else {
    delete next.creatorName;
  }
  writeLocalCompanionMeta(recipe.id, next);

  const encodedRawText = encodeRecipeMeta(recipe.raw_text, next);
  if (typeof window !== "undefined") {
    await upsertRecipeOfflineCache({ ...recipe, raw_text: encodedRawText });
  }

  if (typeof window !== "undefined" && !isBrowserOnline()) {
    await enqueueOfflineAction({
      id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt: new Date().toISOString(),
      type: "save_companion_meta",
      recipeId: recipe.id,
      encodedRawText,
      meta: next,
    });
    return next;
  }

  try {
    const { error } = await supabase
      .from("recipes")
      .update({ raw_text: encodedRawText })
      .eq("id", recipe.id)
      .select()
      .maybeSingle();
    if (error && isNetworkError(error)) {
      await enqueueOfflineAction({
        id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toISOString(),
        type: "save_companion_meta",
        recipeId: recipe.id,
        encodedRawText,
        meta: next,
      });
    }
  } catch (err) {
    if (typeof window !== "undefined" && isNetworkError(err)) {
      await enqueueOfflineAction({
        id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toISOString(),
        type: "save_companion_meta",
        recipeId: recipe.id,
        encodedRawText,
        meta: next,
      });
    }
  }
  return next;
}

export async function updateRecipeAfterReExtract(
  existing: Recipe,
  incoming: SaveRecipeInput,
): Promise<Recipe> {
  const existingMeta = getResolvedRecipeMeta(existing);
  const incomingMeta = parseRecipeMeta(incoming.raw_text);
  const resolvedCreator = normalizeCreatorName(
    incomingMeta.creatorName ?? existingMeta.creatorName,
  );
  const targetStatus = incoming.sync_status ?? "synced";
  const isFullSync = targetStatus === "synced";
  const filteredExistingTags = (existingMeta.tags ?? []).filter((tag) => {
    if (!isFullSync) return true;
    const lower = tag.trim().toLowerCase();
    return lower !== "quick link" && lower !== "needs caption";
  });
  const mergedTags = normalizeSmartTags([...filteredExistingTags, ...(incomingMeta.tags ?? [])]);
  const mergedAiTagged = existingMeta.aiTagged ?? incomingMeta.aiTagged;
  const mergedMeta: RecipeCompanionMeta = {
    ...((incomingMeta.nutrition ?? existingMeta.nutrition)
      ? { nutrition: incomingMeta.nutrition ?? existingMeta.nutrition }
      : {}),
    ...(existingMeta.journal ? { journal: existingMeta.journal } : {}),
    ...(existingMeta.mustTry !== undefined ? { mustTry: existingMeta.mustTry } : {}),
    ...(resolvedCreator ? { creatorName: resolvedCreator } : {}),
    ...(mergedTags.length > 0 ? { tags: mergedTags } : {}),
    ...(mergedAiTagged !== undefined ? { aiTagged: mergedAiTagged } : {}),
    ...(!isFullSync && incomingMeta.quickLinkNeedsCaption !== undefined
      ? { quickLinkNeedsCaption: incomingMeta.quickLinkNeedsCaption }
      : {}),
    ...(!isFullSync && incomingMeta.quickLinkReason
      ? { quickLinkReason: incomingMeta.quickLinkReason }
      : {}),
  };
  writeLocalCompanionMeta(existing.id, mergedMeta);
  const finalRawText =
    Object.keys(mergedMeta).length > 0
      ? encodeRecipeMeta(incoming.raw_text, mergedMeta)
      : incoming.raw_text;

  const { data: updated, error } = await supabase
    .from("recipes")
    .update({
      title: incoming.title || existing.title,
      thumbnail_url: incoming.thumbnail_url || existing.thumbnail_url,
      cuisine: incoming.cuisine,
      meal_type: incoming.meal_type,
      prep_time_minutes: incoming.prep_time_minutes,
      difficulty: incoming.difficulty,
      equipment: incoming.equipment,
      dietary_tags: incoming.dietary_tags,
      instructions: incoming.instructions,
      flavor_profile: incoming.flavor_profile,
      raw_text: finalRawText,
      sync_status: targetStatus,
    })
    .eq("id", existing.id)
    .select()
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }
  if (!updated) {
    throw new Error("Could not update this recipe (sample recipes are read-only).");
  }

  await supabase.from("recipe_ingredients").delete().eq("recipe_id", existing.id);

  let savedIngredients: Ingredient[] = [];
  if (incoming.ingredients.length > 0) {
    const ingredientRows = incoming.ingredients.map((ing) => ({
      recipe_id: existing.id,
      canonical_name: ing.canonical_name.toLowerCase().trim(),
      display_text: ing.display_text.trim(),
      category: ing.category || null,
    }));
    const { data: ingData, error: ingError } = await supabase
      .from("recipe_ingredients")
      .insert(ingredientRows)
      .select();
    if (ingError) {
      throw new Error(ingError.message);
    }
    if (Array.isArray(ingData)) {
      savedIngredients = ingData as Ingredient[];
    }
  }

  const finalRecipe: Recipe = {
    ...updated,
    recipe_ingredients: savedIngredients,
  };
  if (typeof window !== "undefined") {
    await upsertRecipeOfflineCache(finalRecipe);
  }
  return finalRecipe;
}

export async function deleteRecipeFromVault(recipeId: string): Promise<void> {
  if (typeof window !== "undefined") {
    await removeRecipeFromOfflineCache(recipeId);
  }

  if (recipeId.startsWith("offline-")) {
    if (typeof window !== "undefined") {
      await enqueueOfflineAction({
        id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toISOString(),
        type: "delete_recipe",
        recipeId,
      });
    }
    return;
  }

  if (typeof window !== "undefined" && !isBrowserOnline()) {
    await enqueueOfflineAction({
      id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt: new Date().toISOString(),
      type: "delete_recipe",
      recipeId,
    });
    return;
  }

  try {
    const { error: ingErr } = await supabase
      .from("recipe_ingredients")
      .delete()
      .eq("recipe_id", recipeId);
    if (ingErr) {
      throw new Error(ingErr.message);
    }

    const { data: deleted, error } = await supabase
      .from("recipes")
      .delete()
      .eq("id", recipeId)
      .select("id");

    if (error) {
      throw new Error(error.message);
    }
    if (!deleted || deleted.length === 0) {
      throw new Error("Could not remove this recipe (built-in sample recipes are read-only).");
    }
  } catch (err) {
    if (typeof window !== "undefined" && isNetworkError(err)) {
      await enqueueOfflineAction({
        id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toISOString(),
        type: "delete_recipe",
        recipeId,
      });
      return;
    }
    throw err;
  }
}

export async function deleteRecipesFromVault(recipeIds: string[]): Promise<{
  deletedIds: string[];
  skippedReadOnlyCount: number;
}> {
  const uniqueIds = Array.from(new Set(recipeIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { deletedIds: [], skippedReadOnlyCount: 0 };
  }

  const deletedIds: string[] = [];
  const offlineIds = uniqueIds.filter((id) => id.startsWith("offline-"));
  const remoteIds = uniqueIds.filter((id) => !id.startsWith("offline-"));

  if (typeof window !== "undefined") {
    await Promise.all(uniqueIds.map((id) => removeRecipeFromOfflineCache(id)));
  }

  for (const id of offlineIds) {
    if (typeof window !== "undefined") {
      await enqueueOfflineAction({
        id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toISOString(),
        type: "delete_recipe",
        recipeId: id,
      });
    }
    deletedIds.push(id);
  }

  if (remoteIds.length === 0) {
    return { deletedIds, skippedReadOnlyCount: 0 };
  }

  if (typeof window !== "undefined" && !isBrowserOnline()) {
    for (const id of remoteIds) {
      await enqueueOfflineAction({
        id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toISOString(),
        type: "delete_recipe",
        recipeId: id,
      });
      deletedIds.push(id);
    }
    return { deletedIds, skippedReadOnlyCount: 0 };
  }

  const CHUNK_SIZE = 100;
  for (let i = 0; i < remoteIds.length; i += CHUNK_SIZE) {
    const chunk = remoteIds.slice(i, i + CHUNK_SIZE);
    try {
      const { error: ingErr } = await supabase
        .from("recipe_ingredients")
        .delete()
        .in("recipe_id", chunk);
      if (ingErr) {
        throw new Error(ingErr.message);
      }

      const { data: deletedRows, error } = await supabase
        .from("recipes")
        .delete()
        .in("id", chunk)
        .select("id");

      if (error) {
        throw new Error(error.message);
      }

      for (const row of deletedRows ?? []) {
        if (row?.id) deletedIds.push(row.id);
      }
    } catch (err) {
      if (typeof window !== "undefined" && isNetworkError(err)) {
        for (const id of chunk) {
          await enqueueOfflineAction({
            id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            createdAt: new Date().toISOString(),
            type: "delete_recipe",
            recipeId: id,
          });
          deletedIds.push(id);
        }
        continue;
      }
      throw err;
    }
  }

  const deletedSet = new Set(deletedIds);
  const skippedReadOnlyCount = remoteIds.filter((id) => !deletedSet.has(id)).length;
  return { deletedIds, skippedReadOnlyCount };
}

export function useRecipeCompanionMeta(recipe: Recipe): RecipeCompanionMeta {
  const recipeId = recipe.id;
  const rawText = recipe.raw_text;
  const [meta, setMeta] = useState<RecipeCompanionMeta>(() =>
    getResolvedRecipeMeta({ id: recipeId, raw_text: rawText }),
  );

  useEffect(() => {
    const sync = () => setMeta(getResolvedRecipeMeta({ id: recipeId, raw_text: rawText }));
    sync();
    window.addEventListener(META_CHANGE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(META_CHANGE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, [recipeId, rawText]);

  return meta;
}

/**
 * Performs a LIVE check directly against the 'recipes' database table to fetch
 * all saved source_urls, completely bypassing any localStorage or stale cache.
 * Paginates in chunks of 1000 so vaults with 1,000+ recipes are fully checked.
 */
export async function fetchLiveVaultUrls(): Promise<string[]> {
  try {
    const allUrls: string[] = [];
    const pageSize = 1000;
    let from = 0;
    let hasMore = true;

    while (hasMore) {
      const query = supabase.from("recipes").select("source_url");

      if (typeof (query as unknown as { range?: unknown }).range === "function") {
        const { data, error } = await (
          query as unknown as {
            range: (
              from: number,
              to: number,
            ) => Promise<{
              data: Array<{ source_url?: string | null }> | null;
              error: unknown;
            }>;
          }
        ).range(from, from + pageSize - 1);

        if (error) {
          console.warn(
            "[SyncChef] Range query error on recipes table, falling back to direct select:",
            error,
          );
          const fallback = await supabase.from("recipes").select("source_url");
          return (fallback.data ?? [])
            .map((r: { source_url?: string | null }) => r.source_url)
            .filter((u): u is string => typeof u === "string" && u.trim().length > 0);
        }

        if (!data || data.length === 0) {
          break;
        }

        for (const row of data) {
          if (row?.source_url && typeof row.source_url === "string" && row.source_url.trim()) {
            allUrls.push(row.source_url.trim());
          }
        }

        if (data.length < pageSize) {
          hasMore = false;
        } else {
          from += pageSize;
        }
      } else {
        const { data, error } = await query;
        if (error) {
          console.warn("[SyncChef] Could not query recipes table live:", error);
          return [];
        }
        return (data ?? [])
          .map((r: { source_url?: string | null }) => r.source_url)
          .filter((u): u is string => typeof u === "string" && u.trim().length > 0);
      }
    }

    return allUrls;
  } catch (err) {
    console.warn("[SyncChef] Failed live fetch of recipes table:", err);
    return [];
  }
}

export type VaultCompletionRow = Pick<
  Recipe,
  | "source_url"
  | "title"
  | "cuisine"
  | "instructions"
  | "flavor_profile"
  | "raw_text"
  | "sync_status"
> & {
  id?: string | undefined;
  user_id?: string | null | undefined;
  recipe_ingredients?: Array<{ id?: string }> | null | undefined;
};

/**
 * Returns true when a Vault entry failed extraction, timed out, is still a pending
 * placeholder, is a Quick Link / Needs Caption card, or lacks ingredients/instructions
 * / category ("Needs Review / Uncategorized").
 */
export function isIncompleteOrFailedRecipe(recipe: VaultCompletionRow): boolean {
  const status = (recipe.sync_status ?? "").trim().toLowerCase();
  if (
    status === "error" ||
    status === "pending" ||
    status === "extracting" ||
    status === "quick_link" ||
    status === "needs_caption"
  ) {
    return true;
  }

  const flavorLower = (recipe.flavor_profile ?? "").toLowerCase();
  if (flavorLower.includes("quick link / needs caption")) {
    return true;
  }

  const meta = recipe.id
    ? getResolvedRecipeMeta({ id: recipe.id, raw_text: recipe.raw_text })
    : parseRecipeMeta(recipe.raw_text);
  if (meta.quickLinkNeedsCaption) {
    return true;
  }

  const titleLower = (recipe.title ?? "").toLowerCase();
  const rawLower = stripRecipeMeta(recipe.raw_text ?? null).toLowerCase();
  if (
    titleLower.includes("recipe not detected") ||
    flavorLower.includes("recipe not detected") ||
    rawLower.includes("recipe not detected")
  ) {
    return true;
  }

  const cuisines = Array.isArray(recipe.cuisine) ? recipe.cuisine : [];
  const hasUncategorized =
    cuisines.length === 0 || cuisines.some((c) => /^uncategori[sz]ed$/i.test(c.trim()));
  const steps = Array.isArray(recipe.instructions) ? recipe.instructions : [];
  const ingredientCount = Array.isArray(recipe.recipe_ingredients)
    ? recipe.recipe_ingredients.length
    : 0;

  return hasUncategorized || ingredientCount === 0 || steps.length === 0;
}

export function isCompletedVaultRecipe(recipe: VaultCompletionRow): boolean {
  return !isIncompleteOrFailedRecipe(recipe);
}

function isRowCompletedForDedupe(row: VaultCompletionRow): boolean {
  if (!row.source_url || !row.source_url.trim()) return false;
  if (row.user_id === null && (row.sync_status ?? "").trim().toLowerCase() === "synced") {
    return true;
  }
  return isCompletedVaultRecipe(row);
}

/**
 * Live check against Supabase `recipes` returning ONLY source_urls of recipes whose
 * extraction actually succeeded, so failed/incomplete/pending/quick-link items remain
 * eligible to be re-synced from the Import Modal without reporting "Sync 0 New Recipes".
 */
export async function fetchLiveCompletedVaultUrls(): Promise<string[]> {
  try {
    const completedUrls: string[] = [];
    const pageSize = 1000;
    let from = 0;
    let hasMore = true;
    const selectCols =
      "id, user_id, source_url, title, cuisine, instructions, flavor_profile, raw_text, sync_status, recipe_ingredients(id)";

    while (hasMore) {
      const query = supabase.from("recipes").select(selectCols);

      if (typeof (query as unknown as { range?: unknown }).range === "function") {
        const { data, error } = await (
          query as unknown as {
            range: (
              from: number,
              to: number,
            ) => Promise<{
              data: VaultCompletionRow[] | null;
              error: unknown;
            }>;
          }
        ).range(from, from + pageSize - 1);

        if (error) {
          console.warn(
            "[SyncChef] Range query error on completed recipes check, falling back:",
            error,
          );
          const fallback = await supabase.from("recipes").select(selectCols);
          if (!fallback.error && Array.isArray(fallback.data)) {
            return (fallback.data as VaultCompletionRow[])
              .filter(isRowCompletedForDedupe)
              .map((r) => r.source_url.trim());
          }
          return await fetchLiveVaultUrls();
        }

        if (!data || data.length === 0) {
          break;
        }

        for (const row of data) {
          if (isRowCompletedForDedupe(row)) {
            completedUrls.push(row.source_url.trim());
          }
        }

        if (data.length < pageSize) {
          hasMore = false;
        } else {
          from += pageSize;
        }
      } else {
        const { data, error } = await query;
        if (error) {
          console.warn("[SyncChef] Could not query completed recipes live:", error);
          return await fetchLiveVaultUrls();
        }
        return ((data ?? []) as VaultCompletionRow[])
          .filter(isRowCompletedForDedupe)
          .map((r) => r.source_url.trim());
      }
    }

    return completedUrls;
  } catch (err) {
    console.warn("[SyncChef] Failed live fetch of completed recipes:", err);
    return await fetchLiveVaultUrls();
  }
}
