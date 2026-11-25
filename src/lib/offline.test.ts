import { describe, expect, it } from "vitest";
import { selectBestFlashModelCandidates } from "./gemini.server";
import {
  mergeQueuedAction,
  buildOfflinePendingRecipePlaceholder,
  applyOfflineOverlayToRecipes,
} from "./offline-store";
import { normalizeSmartTags, normalizeSmartTag } from "./companion-meta";
import {
  deriveSmartRecipeTags,
  getRecipeSmartTags,
  recipeMatchesSelectedTags,
} from "./power-features";
import type { Recipe } from "./recipes";

describe("Self-Healing Gemini Model Candidate Selector", () => {
  it("prefers gemini-2.5-flash and filters out deprecated, TTS/image, or non-generateContent models", () => {
    const mockApiModels = [
      { name: "models/gemini-pro", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-1.5-flash", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-4-hydrogen", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-2.5-flash-tts", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-2.5-flash-image", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-2.5-flash-lite", supportedGenerationMethods: ["generateContent"] },
      { name: "models/unsupported-model", supportedGenerationMethods: ["embedContent"] },
    ];

    const selected = selectBestFlashModelCandidates(mockApiModels);
    expect(selected[0]).toBe("gemini-3.5-flash-lite");
    expect(selected).toContain("gemini-2.5-flash");
    // Should exclude gemini-pro, gemini-1.5, gemini-4-*, tts, image, and non-generateContent
    expect(selected).not.toContain("gemini-pro");
    expect(selected).not.toContain("gemini-1.5-flash");
    expect(selected).not.toContain("gemini-4-hydrogen");
    expect(selected).not.toContain("gemini-2.5-flash-tts");
    expect(selected).not.toContain("gemini-2.5-flash-image");
    expect(selected).not.toContain("unsupported-model");
  });
});

describe("Offline Queue & Overlay Helpers", () => {
  it("deduplicates companion meta actions and handles offline recipe creation and deletion", () => {
    const action1 = {
      id: "a1",
      createdAt: "2026-01-01T00:00:00.000Z",
      type: "save_companion_meta" as const,
      recipeId: "r1",
      encodedRawText: "meta1",
      meta: {},
    };
    const action2 = {
      id: "a2",
      createdAt: "2026-01-01T01:00:00.000Z",
      type: "save_companion_meta" as const,
      recipeId: "r1",
      encodedRawText: "meta2",
      meta: {},
    };

    const merged = mergeQueuedAction([action1], action2);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.encodedRawText).toBe("meta2");
  });

  it("builds offline pending recipe placeholder and applies overlay correctly", () => {
    const placeholder = buildOfflinePendingRecipePlaceholder({
      tempId: "offline-123",
      url: "https://youtube.com/shorts/test",
      platform: "youtube",
      hintTitle: "Queued Teriyaki",
    });

    expect(placeholder.id).toBe("offline-123");
    expect(placeholder.title).toBe("Queued Teriyaki");
    expect(placeholder.sync_status).toBe("pending_offline");

    const baseRecipes: Recipe[] = [];
    const queue = [
      {
        id: "act-1",
        createdAt: "2026-01-01T00:00:00.000Z",
        type: "extract_and_save_url" as const,
        tempId: "offline-123",
        url: "https://youtube.com/shorts/test",
        hintTitle: "Queued Teriyaki",
      },
    ];

    const overlaid = applyOfflineOverlayToRecipes(baseRecipes, queue);
    expect(overlaid).toHaveLength(1);
    expect(overlaid[0]?.id).toBe("offline-123");
  });
});

describe("Smart Recipe Tags System", () => {
  it("normalizes tags and derives smart tags accurately", () => {
    expect(normalizeSmartTag("#quick <15m")).toBe("Quick <15m");
    expect(normalizeSmartTag("  one-pan ")).toBe("One-Pan");
    expect(normalizeSmartTag("recipe")).toBeNull();

    const tags = normalizeSmartTags(["Quick <15m", "One-Pan", "Quick <15m", "High-Protein"]);
    expect(tags).toEqual(["Quick <15m", "One-Pan", "High-Protein"]);

    const sampleRecipe: Recipe = {
      id: "sr1",
      user_id: null,
      source_url: "https://youtube.com/shorts/t1",
      platform: "youtube",
      title: "10-Min Spicy Paneer Wrap",
      thumbnail_url: null,
      cuisine: ["Indian"],
      meal_type: ["Lunch"],
      prep_time_minutes: 12,
      difficulty: "Easy",
      equipment: ["Skillet"],
      dietary_tags: ["Vegetarian"],
      instructions: ["Cook fast."],
      flavor_profile: "Spicy and tangy",
      raw_text: null,
      sync_status: "synced",
      created_at: "2026-01-01T00:00:00.000Z",
      recipe_ingredients: [
        {
          id: "si1",
          recipe_id: "sr1",
          canonical_name: "paneer",
          display_text: "200g paneer",
          category: "Dairy",
        },
      ],
    };

    const derived = deriveSmartRecipeTags(sampleRecipe);
    expect(derived).toContain("Quick <15m");
    expect(derived).toContain("Spicy");
    expect(derived).toContain("Vegetarian");

    const smartTags = getRecipeSmartTags(sampleRecipe);
    expect(smartTags).toContain("Quick <15m");

    expect(recipeMatchesSelectedTags(sampleRecipe, ["Quick <15m", "Spicy"])).toBe(true);
    expect(recipeMatchesSelectedTags(sampleRecipe, ["Air Fryer"])).toBe(false);
  });
});
