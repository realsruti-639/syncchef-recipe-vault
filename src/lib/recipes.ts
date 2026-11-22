import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";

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
  const words = query.toLowerCase().split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w));
  if (!words.length) return true;
  const hay = [
    r.title, r.flavor_profile, r.difficulty, r.raw_text,
    ...r.cuisine, ...r.meal_type, ...r.dietary_tags, ...r.equipment,
    ...r.recipe_ingredients.flatMap((i) => [i.canonical_name, i.display_text]),
  ].join(" ").toLowerCase();
  return words.every((w) => hay.includes(w) || hay.includes(w.replace(/s$/, "")));
}
const STOP = new Set(["with","and","the","for","something","what","can","make","i","me","a","an","some","recipe","recipes","dish","using","have","to","of","my"]);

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
