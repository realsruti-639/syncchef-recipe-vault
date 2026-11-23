import { queryOptions } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import {
  encodeRecipeMeta,
  getResolvedRecipeMeta,
  META_CHANGE_EVENT,
  parseRecipeMeta,
  writeLocalCompanionMeta,
  type CookingJournal,
  type NutritionEstimate,
  type RecipeCompanionMeta,
} from "./companion-meta";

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

/** Keyword search across title, cuisine, tags, flavor and ingredients. Every word must match. */
export function matchesQuery(r: Recipe, query: string): boolean {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP.has(w));
  if (!words.length) return true;
  const hay = [
    r.title,
    r.flavor_profile,
    r.difficulty,
    r.raw_text,
    ...r.cuisine,
    ...r.meal_type,
    ...r.dietary_tags,
    ...r.equipment,
    ...r.recipe_ingredients.flatMap((i) => [i.canonical_name, i.display_text]),
  ]
    .join(" ")
    .toLowerCase();
  return words.every((w) => hay.includes(w) || hay.includes(w.replace(/s$/, "")));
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
    const { data, error } = await supabase
      .from("recipes")
      .select("*, recipe_ingredients(*)")
      .order("created_at", { ascending: false });
    if (error) throw error;
    return data as Recipe[];
  },
});

export const recipeQuery = (id: string) =>
  queryOptions({
    queryKey: ["recipes", id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("recipes")
        .select("*, recipe_ingredients(*)")
        .eq("id", id)
        .maybeSingle();
      if (error) throw error;
      return data as Recipe | null;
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
}

export async function saveExtractedRecipe(input: SaveRecipeInput): Promise<Recipe> {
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
      sync_status: "synced",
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

  return {
    ...inserted,
    recipe_ingredients: savedIngredients,
  };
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

  const mergedRawText = [existing.raw_text, incoming.raw_text]
    .filter((t): t is string => Boolean(t && t.trim()))
    .join("\n\n---\n\n");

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

  return {
    ...updated,
    recipe_ingredients: [...existing.recipe_ingredients, ...insertedIngredients],
  };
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
  try {
    await supabase
      .from("recipes")
      .update({ raw_text: encodedRawText })
      .eq("id", recipe.id)
      .select()
      .maybeSingle();
  } catch {
    // Shared sample recipes (user_id IS NULL) are read-only in live Supabase RLS; local mirror persists them cleanly
  }

  return next;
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

export async function updateRecipeAfterReExtract(
  existing: Recipe,
  incoming: SaveRecipeInput,
): Promise<Recipe> {
  const existingMeta = getResolvedRecipeMeta(existing);
  const incomingMeta = parseRecipeMeta(incoming.raw_text);
  const mergedMeta: RecipeCompanionMeta = {
    ...((incomingMeta.nutrition ?? existingMeta.nutrition)
      ? { nutrition: incomingMeta.nutrition ?? existingMeta.nutrition }
      : {}),
    ...(existingMeta.journal ? { journal: existingMeta.journal } : {}),
    ...(existingMeta.mustTry !== undefined ? { mustTry: existingMeta.mustTry } : {}),
  };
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
      sync_status: "synced",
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

  return {
    ...updated,
    recipe_ingredients: savedIngredients,
  };
}

export async function deleteRecipeFromVault(recipeId: string): Promise<void> {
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
