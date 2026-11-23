import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

const ExtractInputSchema = z.object({
  url: z.string().url("Please enter a valid URL"),
  notes: z.string().max(15_000).optional(),
  hintTitle: z.string().max(300).optional(),
  forceDeepVideo: z.boolean().optional(),
  skipNonRecipes: z.boolean().optional(),
});

const PlaylistInputSchema = z.object({
  url: z.string().url("Please enter a valid YouTube playlist URL"),
});

const VaultRecipeSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  platform: z.string(),
  cuisine: z.array(z.string()),
  meal_type: z.array(z.string()),
  prep_time_minutes: z.number().nullable(),
  difficulty: z.string().nullable(),
  equipment: z.array(z.string()),
  dietary_tags: z.array(z.string()),
  flavor_profile: z.string().nullable(),
  ingredients: z.array(z.string()),
});

const VaultSearchInputSchema = z.object({
  query: z.string().max(500),
  recipes: z.array(VaultRecipeSummarySchema).max(500),
});

const SwapIngredientInputSchema = z.object({
  dishTitle: z.string().min(1).max(300),
  cuisine: z.array(z.string()).max(10),
  ingredientDisplayText: z.string().min(1).max(300),
  canonicalName: z.string().min(1).max(150),
  dietaryTags: z.array(z.string()).max(10),
});

const NutritionEstimateInputSchema = z.object({
  title: z.string().min(1).max(300),
  ingredients: z.array(z.string()).min(1).max(60),
  servingsHint: z.number().int().min(1).max(24).optional(),
});

const HealthyTwistInputSchema = z.object({
  title: z.string().min(1).max(300),
  ingredients: z.array(z.string()).max(60),
  instructions: z.array(z.string()).max(40),
  dietaryTags: z.array(z.string()).max(10),
});

const PairingsInputSchema = z.object({
  title: z.string().min(1).max(300),
  cuisine: z.array(z.string()).max(10),
  flavorProfile: z.string().max(500),
  ingredients: z.array(z.string()).max(60),
  dietaryTags: z.array(z.string()).max(10),
});

export const extractRecipeFn = createServerFn({ method: "POST" })
  .inputValidator(ExtractInputSchema)
  .handler(async ({ data }) => {
    const { extractRecipeServer } = await import("./extractor.server");
    return extractRecipeServer({
      url: data.url,
      ...(data.notes !== undefined ? { notes: data.notes } : {}),
      ...(data.hintTitle !== undefined ? { hintTitle: data.hintTitle } : {}),
      ...(data.forceDeepVideo !== undefined ? { forceDeepVideo: data.forceDeepVideo } : {}),
      ...(data.skipNonRecipes !== undefined ? { skipNonRecipes: data.skipNonRecipes } : {}),
    });
  });

export const fetchYoutubePlaylistFn = createServerFn({ method: "POST" })
  .inputValidator(PlaylistInputSchema)
  .handler(async ({ data }) => {
    const { fetchYoutubePlaylistServer } = await import("./extractor.server");
    return fetchYoutubePlaylistServer(data.url);
  });

export const searchVaultAiFn = createServerFn({ method: "POST" })
  .inputValidator(VaultSearchInputSchema)
  .handler(async ({ data }) => {
    const { searchVaultAiServer } = await import("./extractor.server");
    return searchVaultAiServer({
      query: data.query,
      recipes: data.recipes,
    });
  });

export const suggestIngredientSwapsFn = createServerFn({ method: "POST" })
  .inputValidator(SwapIngredientInputSchema)
  .handler(async ({ data }) => {
    const { suggestIngredientSwapsServer } = await import("./extractor.server");
    return suggestIngredientSwapsServer(data);
  });

export const estimateRecipeNutritionFn = createServerFn({ method: "POST" })
  .inputValidator(NutritionEstimateInputSchema)
  .handler(async ({ data }) => {
    const { estimateRecipeNutritionServer } = await import("./extractor.server");
    return estimateRecipeNutritionServer({
      title: data.title,
      ingredients: data.ingredients,
      ...(data.servingsHint !== undefined ? { servingsHint: data.servingsHint } : {}),
    });
  });

export const suggestHealthyTwistFn = createServerFn({ method: "POST" })
  .inputValidator(HealthyTwistInputSchema)
  .handler(async ({ data }) => {
    const { suggestHealthyTwistServer } = await import("./extractor.server");
    return suggestHealthyTwistServer(data);
  });

export const suggestPairingsFn = createServerFn({ method: "POST" })
  .inputValidator(PairingsInputSchema)
  .handler(async ({ data }) => {
    const { suggestPairingsServer } = await import("./extractor.server");
    return suggestPairingsServer(data);
  });
