import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

const ExtractInputSchema = z.object({
  url: z.string().url("Please enter a valid URL"),
  notes: z.string().max(15_000).optional(),
  hintTitle: z.string().max(300).optional(),
  collectionTag: z.string().max(120).optional(),
  clientThumbnailUrl: z.string().url().nullable().optional(),
  clientAuthor: z.string().max(100).optional(),
  forceDeepVideo: z.boolean().optional(),
  skipNonRecipes: z.boolean().optional(),
  allowSearchFallback: z.boolean().optional(),
});

const ExtractBatchInputSchema = z.object({
  items: z
    .array(
      z.object({
        url: z.string().url("Please enter a valid URL"),
        notes: z.string().max(15_000).optional(),
        hintTitle: z.string().max(300).optional(),
        collectionTag: z.string().max(120).optional(),
        clientThumbnailUrl: z.string().url().nullable().optional(),
        clientAuthor: z.string().max(100).optional(),
      }),
    )
    .min(1)
    .max(2),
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

const BoostFlavorInputSchema = z.object({
  title: z.string().min(1).max(300),
  cuisine: z.array(z.string()).max(10),
  flavorProfile: z.string().max(500),
  ingredients: z.array(z.string()).max(60),
  instructions: z.array(z.string()).max(40),
});

const FusionRecipeSummarySchema = z.object({
  id: z.string(),
  title: z.string().min(1).max(300),
  platform: z.enum(["instagram", "youtube", "pinterest"]),
  source_url: z.string(),
  thumbnail_url: z.string().nullable(),
  cuisine: z.array(z.string()).max(15),
  meal_type: z.array(z.string()).max(15),
  prep_time_minutes: z.number().nullable(),
  difficulty: z.string().nullable(),
  equipment: z.array(z.string()).max(20),
  dietary_tags: z.array(z.string()).max(15),
  flavor_profile: z.string().nullable(),
  ingredients: z.array(z.string()).max(60),
  instructions: z.array(z.string()).max(40),
});

const FuseRecipesInputSchema = z.object({
  recipeA: FusionRecipeSummarySchema,
  recipeB: FusionRecipeSummarySchema,
});

const PrepBlueprintInputSchema = z.object({
  recipes: z
    .array(
      z.object({
        title: z.string().min(1).max(300),
        prepTimeMinutes: z.number().nullable(),
        ingredients: z.array(z.string()).max(60),
        instructions: z.array(z.string()).max(40),
      }),
    )
    .min(1)
    .max(14),
});

const CompareVersionsInputSchema = z.object({
  dishTopic: z.string().max(200).optional(),
  recipes: z
    .array(
      z.object({
        id: z.string(),
        title: z.string().min(1).max(300),
        platform: z.string(),
        creatorName: z.string().nullable(),
        prepTimeMinutes: z.number().nullable(),
        difficulty: z.string().nullable(),
        equipment: z.array(z.string()).max(20),
        flavorProfile: z.string().nullable(),
        ingredients: z.array(z.string()).max(60),
        instructions: z.array(z.string()).max(40),
      }),
    )
    .min(2)
    .max(5),
});

const FeastPlannerInputSchema = z.object({
  guestCount: z.number().int().min(1).max(30),
  vibe: z.string().max(300),
  recipes: z
    .array(
      VaultRecipeSummarySchema.extend({
        servings: z.number().int().min(1).max(24).nullable().optional(),
      }),
    )
    .min(1)
    .max(500),
});

export const extractRecipeFn = createServerFn({ method: "POST" })
  .inputValidator(ExtractInputSchema)
  .handler(async ({ data }) => {
    const { extractRecipeServer } = await import("./extractor.server");
    return extractRecipeServer({
      url: data.url,
      ...(data.notes !== undefined ? { notes: data.notes } : {}),
      ...(data.hintTitle !== undefined ? { hintTitle: data.hintTitle } : {}),
      ...(data.collectionTag !== undefined ? { collectionTag: data.collectionTag } : {}),
      ...(data.clientThumbnailUrl !== undefined
        ? { clientThumbnailUrl: data.clientThumbnailUrl }
        : {}),
      ...(data.clientAuthor !== undefined ? { clientAuthor: data.clientAuthor } : {}),
      ...(data.forceDeepVideo !== undefined ? { forceDeepVideo: data.forceDeepVideo } : {}),
      ...(data.skipNonRecipes !== undefined ? { skipNonRecipes: data.skipNonRecipes } : {}),
      ...(data.allowSearchFallback !== undefined
        ? { allowSearchFallback: data.allowSearchFallback }
        : {}),
    });
  });

export const extractRecipeBatchFn = createServerFn({ method: "POST" })
  .inputValidator(ExtractBatchInputSchema)
  .handler(async ({ data }) => {
    const { extractRecipeBatchServer } = await import("./extractor.server");
    return extractRecipeBatchServer({
      items: data.items.map((item) => ({
        url: item.url,
        ...(item.notes !== undefined ? { notes: item.notes } : {}),
        ...(item.hintTitle !== undefined ? { hintTitle: item.hintTitle } : {}),
        ...(item.collectionTag !== undefined ? { collectionTag: item.collectionTag } : {}),
        ...(item.clientThumbnailUrl !== undefined
          ? { clientThumbnailUrl: item.clientThumbnailUrl }
          : {}),
        ...(item.clientAuthor !== undefined ? { clientAuthor: item.clientAuthor } : {}),
      })),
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

export const decodeCravingAiFn = createServerFn({ method: "POST" })
  .inputValidator(VaultSearchInputSchema)
  .handler(async ({ data }) => {
    const { decodeCravingAiServer } = await import("./extractor.server");
    return decodeCravingAiServer({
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

export const boostFlavorNaturallyFn = createServerFn({ method: "POST" })
  .inputValidator(BoostFlavorInputSchema)
  .handler(async ({ data }) => {
    const { boostFlavorNaturallyServer } = await import("./extractor.server");
    return boostFlavorNaturallyServer(data);
  });

export const fuseRecipesFn = createServerFn({ method: "POST" })
  .inputValidator(FuseRecipesInputSchema)
  .handler(async ({ data }) => {
    const { fuseRecipesServer } = await import("./extractor.server");
    return fuseRecipesServer(data);
  });

export const generateMasterPrepBlueprintFn = createServerFn({ method: "POST" })
  .inputValidator(PrepBlueprintInputSchema)
  .handler(async ({ data }) => {
    const { generateMasterPrepBlueprintServer } = await import("./extractor.server");
    return generateMasterPrepBlueprintServer(data);
  });

export const compareRecipeVersionsFn = createServerFn({ method: "POST" })
  .inputValidator(CompareVersionsInputSchema)
  .handler(async ({ data }) => {
    const { compareRecipeVersionsServer } = await import("./extractor.server");
    return compareRecipeVersionsServer({
      ...(data.dishTopic !== undefined ? { dishTopic: data.dishTopic } : {}),
      recipes: data.recipes,
    });
  });

export const planFeastMenuFn = createServerFn({ method: "POST" })
  .inputValidator(FeastPlannerInputSchema)
  .handler(async ({ data }) => {
    const { planFeastMenuServer } = await import("./extractor.server");
    return planFeastMenuServer({
      guestCount: data.guestCount,
      vibe: data.vibe,
      recipes: data.recipes.map((r) => ({
        ...r,
        ...(r.servings !== undefined ? { servings: r.servings } : {}),
      })),
    });
  });

const TakeoutCrusherInputSchema = z.object({
  takeoutQuery: z.string().min(1).max(300),
  recipes: z.array(VaultRecipeSummarySchema).max(500),
});

export const beatTakeoutCravingFn = createServerFn({ method: "POST" })
  .inputValidator(TakeoutCrusherInputSchema)
  .handler(async ({ data }) => {
    const { beatTakeoutCravingServer } = await import("./extractor.server");
    return beatTakeoutCravingServer({
      takeoutQuery: data.takeoutQuery,
      recipes: data.recipes,
    });
  });

const ScreenshotOcrInputSchema = z.object({
  images: z
    .array(
      z.object({
        mimeType: z.string().min(1).max(60),
        base64Data: z.string().min(10).max(8_000_000),
      }),
    )
    .min(1)
    .max(6),
  platformSource: z.enum(["instagram", "youtube", "pinterest"]).optional(),
  sourceUrl: z.string().max(1000).optional(),
  hintTitle: z.string().max(300).optional(),
  notes: z.string().max(5000).optional(),
  collectionTag: z.string().max(120).optional(),
});

export const extractRecipeFromScreenshotsFn = createServerFn({ method: "POST" })
  .inputValidator(ScreenshotOcrInputSchema)
  .handler(async ({ data }) => {
    const { extractRecipeFromScreenshotsServer } = await import("./extractor.server");
    return extractRecipeFromScreenshotsServer({
      images: data.images,
      ...(data.platformSource !== undefined ? { platformSource: data.platformSource } : {}),
      ...(data.sourceUrl !== undefined ? { sourceUrl: data.sourceUrl } : {}),
      ...(data.hintTitle !== undefined ? { hintTitle: data.hintTitle } : {}),
      ...(data.notes !== undefined ? { notes: data.notes } : {}),
      ...(data.collectionTag !== undefined ? { collectionTag: data.collectionTag } : {}),
    });
  });

const GeminiModelInfoInputSchema = z.object({
  forceRefresh: z.boolean().optional(),
});

export const getActiveGeminiModelInfoFn = createServerFn({ method: "POST" })
  .inputValidator(GeminiModelInfoInputSchema)
  .handler(async ({ data }) => {
    const { getActiveGeminiModelStatus } = await import("./gemini.server");
    return getActiveGeminiModelStatus({
      ...(data.forceRefresh !== undefined ? { forceRefresh: data.forceRefresh } : {}),
    });
  });

export const getGeminiClientKeyFn = createServerFn({ method: "POST" }).handler(async () => {
  return {
    apiKey: process.env["GEMINI_API_KEY"]?.trim() || "",
  };
});

const AutoTagRecipesInputSchema = z.object({
  recipes: z.array(VaultRecipeSummarySchema).min(1).max(35),
});

export const autoTagRecipesFn = createServerFn({ method: "POST" })
  .inputValidator(AutoTagRecipesInputSchema)
  .handler(async ({ data }) => {
    const { autoTagRecipesServer } = await import("./extractor.server");
    return autoTagRecipesServer({ recipes: data.recipes });
  });

const QuickModifyInputSchema = z.object({
  mode: z.enum(["high_protein", "spicier", "simplify"]),
  title: z.string().min(1).max(300),
  cuisine: z.array(z.string()).max(15),
  prepTimeMinutes: z.number().nullable(),
  ingredients: z.array(z.string()).max(60),
  instructions: z.array(z.string()).max(40),
});

export const modifyRecipeVariationFn = createServerFn({ method: "POST" })
  .inputValidator(QuickModifyInputSchema)
  .handler(async ({ data }) => {
    const { modifyRecipeVariationServer } = await import("./extractor.server");
    return modifyRecipeVariationServer({
      mode: data.mode,
      title: data.title,
      cuisine: data.cuisine,
      prepTimeMinutes: data.prepTimeMinutes,
      ingredients: data.ingredients,
      instructions: data.instructions,
    });
  });
