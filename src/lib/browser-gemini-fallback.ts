import { getGeminiClientKeyFn } from "./sync-server-fns";
import { tryClientCorsInstagramFallback } from "./client-instagram-fallback";
import { detectPlatform, type Recipe, type SaveRecipeInput } from "./recipes";
import {
  encodeRecipeMeta,
  formatInstagramCollectionTag,
  normalizeCreatorName,
  parseRecipeMeta,
  stripRecipeMeta,
} from "./companion-meta";

let cachedGeminiKey: string | null = null;

async function getBrowserGeminiApiKey(): Promise<string> {
  if (cachedGeminiKey) return cachedGeminiKey;
  try {
    const res = await getGeminiClientKeyFn();
    if (res?.apiKey) {
      cachedGeminiKey = res.apiKey;
      return res.apiKey;
    }
  } catch (err) {
    console.warn("[BrowserGeminiFallback] Failed to fetch Gemini key from server:", err);
  }
  return "";
}

interface ParsedGeminiRecipeJson {
  is_recipe?: boolean;
  title?: string;
  creator_name?: string;
  cuisine?: string[];
  meal_type?: string[];
  prep_time_minutes?: number;
  difficulty?: string;
  equipment?: string[];
  dietary_tags?: string[];
  smart_tags?: string[];
  ingredients?: Array<{
    canonical_name?: string;
    display_text: string;
    category?: string;
  }>;
  instructions?: string[];
  flavor_profile?: string;
  nutrition_estimate?: {
    calories?: number;
    protein_g?: number;
    carbs_g?: number;
    fat_g?: number;
    fiber_g?: number;
    sugar_g?: number;
    servings?: number;
  };
}

export interface BrowserGeminiFallbackResult {
  ok: boolean;
  recipe?: SaveRecipeInput;
  error?: string;
  isNonRecipe?: boolean;
}

/**
 * Direct Browser-Side Gemini Fallback:
 * If the server extraction call times out or fails (e.g. Cloud Run socket hang),
 * this retries the single item directly from the user's browser via direct fetch to
 * https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent.
 * This completely bypasses Cloud Run server sockets so extraction can never be blocked.
 */
export async function extractRecipeInBrowserFallback(params: {
  url: string;
  hintTitle?: string;
  collectionTag?: string;
  existingRecipe?: Recipe | null;
}): Promise<BrowserGeminiFallbackResult> {
  const apiKey = await getBrowserGeminiApiKey();
  if (!apiKey) {
    return { ok: false, error: "GEMINI_API_KEY is not configured on server" };
  }

  const platform = detectPlatform(params.url) ?? params.existingRecipe?.platform ?? "instagram";
  let title = params.hintTitle ?? params.existingRecipe?.title;
  let author: string | undefined;
  let caption: string | undefined;
  let thumbnailUrl = params.existingRecipe?.thumbnail_url ?? null;

  if (params.existingRecipe?.raw_text) {
    caption = stripRecipeMeta(params.existingRecipe.raw_text).trim();
    const existingMeta = parseRecipeMeta(params.existingRecipe.raw_text);
    if (existingMeta.creatorName) author = existingMeta.creatorName;
  }

  // If caption is empty or minimal, fetch client CORS fallback (Microlink/Jina reader)
  if (!caption || caption.length < 35) {
    try {
      const clientMeta = await tryClientCorsInstagramFallback(params.url);
      if (clientMeta.caption && clientMeta.caption.length > (caption?.length ?? 0)) {
        caption = clientMeta.caption;
      }
      if (clientMeta.title && !title) title = clientMeta.title;
      if (clientMeta.author && !author) author = clientMeta.author;
      if (clientMeta.thumbnailUrl && !thumbnailUrl) thumbnailUrl = clientMeta.thumbnailUrl;
    } catch {
      // Continue with whatever metadata we have
    }
  }

  const postContext = [
    `URL: ${params.url}`,
    `Platform: ${platform}`,
    params.collectionTag ? `Collection: ${params.collectionTag}` : "",
    title ? `Title / Bookmark: ${title}` : "",
    author ? `Creator: ${author}` : "",
    caption ? `Caption / Notes:\n${caption}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const prompt = `You are SyncChef's culinary recipe extractor.
Extract the recipe details from the following social media post and return strictly a valid JSON object matching this schema:
{
  "is_recipe": true,
  "title": "Clean dish name without hashtags",
  "creator_name": "Creator name or @handle",
  "cuisine": ["General"],
  "meal_type": ["Dinner"],
  "prep_time_minutes": 25,
  "difficulty": "Easy",
  "equipment": ["Pan", "Knife"],
  "dietary_tags": ["High-Protein"],
  "smart_tags": ["Quick <15m", "One-Pan"],
  "ingredients": [
    { "canonical_name": "chicken breast", "display_text": "500g chicken breast, cubed", "category": "Protein" }
  ],
  "instructions": [
    "Step 1...",
    "Step 2..."
  ],
  "flavor_profile": "Savory and rich",
  "nutrition_estimate": {
    "calories": 450,
    "protein_g": 35,
    "carbs_g": 30,
    "fat_g": 15,
    "fiber_g": 4,
    "sugar_g": 3,
    "servings": 2
  }
}

If this post does NOT teach or depict a cooking recipe (e.g. fashion outfit, travel clip, workout, quote), set is_recipe to false, ingredients to [], and instructions to [].

Post Details:
${postContext}`;

  const modelsToTry = ["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-3.6-flash"];

  for (const model of modelsToTry) {
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: "application/json",
            thinkingConfig: { thinkingLevel: "MINIMAL" },
          },
        }),
        signal: AbortSignal.timeout(14_000),
      });

      if (!res.ok) {
        const errText = await res.text();
        console.warn(
          `[BrowserGeminiFallback] Model ${model} returned HTTP ${res.status}:`,
          errText,
        );
        if (res.status === 404 || res.status === 400) {
          continue; // Try next model in fallback list
        }
        return { ok: false, error: `Gemini HTTP ${res.status}: ${errText.slice(0, 100)}` };
      }

      const data = (await res.json()) as {
        candidates?: Array<{
          content?: {
            parts?: Array<{ text?: string }>;
          };
        }>;
      };

      const rawJson = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      if (!rawJson) {
        continue;
      }

      const parsed = JSON.parse(rawJson) as ParsedGeminiRecipeJson;

      if (parsed.is_recipe === false) {
        return {
          ok: false,
          isNonRecipe: true,
          error: "Not a food/drink recipe",
        };
      }

      const resolvedTitle = parsed.title?.trim() || title || params.hintTitle || "Saved Recipe";

      const resolvedAuthor =
        normalizeCreatorName(parsed.creator_name) ?? normalizeCreatorName(author) ?? undefined;

      const rawBody = caption || resolvedTitle;
      const companionMeta = {
        ...(resolvedAuthor ? { creatorName: resolvedAuthor } : {}),
        ...(parsed.smart_tags?.length ? { tags: parsed.smart_tags } : {}),
        ...(parsed.nutrition_estimate
          ? {
              nutrition: {
                calories: Number(parsed.nutrition_estimate.calories) || 450,
                protein_g: Number(parsed.nutrition_estimate.protein_g) || 30,
                carbs_g: Number(parsed.nutrition_estimate.carbs_g) || 35,
                fat_g: Number(parsed.nutrition_estimate.fat_g) || 15,
                ...(parsed.nutrition_estimate.fiber_g !== undefined
                  ? { fiber_g: Number(parsed.nutrition_estimate.fiber_g) }
                  : {}),
                ...(parsed.nutrition_estimate.sugar_g !== undefined
                  ? { sugar_g: Number(parsed.nutrition_estimate.sugar_g) }
                  : {}),
                servings: Number(parsed.nutrition_estimate.servings) || 2,
              },
            }
          : {}),
      };

      const formattedCollection = formatInstagramCollectionTag(params.collectionTag);
      const ingredients = (parsed.ingredients || []).map((ing) => ({
        canonical_name: (ing.canonical_name || ing.display_text || "").toLowerCase().trim(),
        display_text: (ing.display_text || ing.canonical_name || "").trim(),
        category: ing.category || "Produce",
      }));

      const recipeInput: SaveRecipeInput = {
        title: resolvedTitle,
        platform,
        source_url: params.url,
        thumbnail_url: thumbnailUrl,
        cuisine: parsed.cuisine?.length ? parsed.cuisine : ["General"],
        meal_type: parsed.meal_type?.length ? parsed.meal_type : ["Dinner"],
        prep_time_minutes: parsed.prep_time_minutes || 20,
        difficulty: parsed.difficulty || "Medium",
        equipment: parsed.equipment || [],
        dietary_tags: parsed.dietary_tags || [],
        instructions:
          parsed.instructions?.length && parsed.instructions.length > 0
            ? parsed.instructions
            : ["See original post for instructions."],
        flavor_profile: parsed.flavor_profile || "",
        ingredients:
          ingredients.length > 0
            ? ingredients
            : [
                {
                  canonical_name: "ingredients",
                  display_text: "See original post",
                  category: "Other",
                },
              ],
        raw_text: encodeRecipeMeta(
          formattedCollection ? `${rawBody}\n\nCollection: ${formattedCollection}` : rawBody,
          companionMeta,
        ),
        sync_status: "synced",
      };

      return { ok: true, recipe: recipeInput };
    } catch (modelErr) {
      console.warn(`[BrowserGeminiFallback] Attempt with ${model} failed:`, modelErr);
    }
  }

  return { ok: false, error: "All browser Gemini models failed or timed out" };
}
