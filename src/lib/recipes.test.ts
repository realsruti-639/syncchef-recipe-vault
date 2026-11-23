import { describe, expect, it } from "vitest";
import { detectPlatform } from "./recipes";
import {
  extractInstagramCode,
  extractPinterestPinId,
  extractSharedRecipeInput,
  extractYoutubePlaylistId,
  extractYoutubeVideoId,
  normalizeSocialUrl,
  parseImportFileContent,
} from "./import-parsers";

describe("detectPlatform", () => {
  it("recognises the three supported platforms", () => {
    expect(detectPlatform("https://www.instagram.com/reel/abc")).toBe("instagram");
    expect(detectPlatform("https://youtube.com/shorts/x")).toBe("youtube");
    expect(detectPlatform("https://youtu.be/x")).toBe("youtube");
    expect(detectPlatform("https://pin.it/abc")).toBe("pinterest");
  });
  it("rejects other sites", () => {
    expect(detectPlatform("https://tiktok.com/@a")).toBeNull();
  });
});

describe("URL extractors & normalization", () => {
  it("extracts YouTube video and playlist IDs", () => {
    expect(extractYoutubeVideoId("https://youtube.com/shorts/abc123XYZ?si=track")).toBe(
      "abc123XYZ",
    );
    expect(extractYoutubeVideoId("https://youtu.be/xyz987ABC")).toBe("xyz987ABC");
    expect(
      extractYoutubePlaylistId(
        "https://www.youtube.com/playlist?list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf",
      ),
    ).toBe("PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf");
  });

  it("extracts Instagram shortcodes and Pinterest pin IDs", () => {
    expect(extractInstagramCode("https://www.instagram.com/reel/C5xY123abc/?igsh=123")).toEqual({
      kind: "reel",
      code: "C5xY123abc",
    });
    expect(extractPinterestPinId("https://www.pinterest.com/pin/1234567890123/")).toBe(
      "1234567890123",
    );
  });

  it("normalizes social URLs by stripping tracking parameters", () => {
    expect(normalizeSocialUrl("https://www.instagram.com/reel/C5xY123/?igsh=foo")).toBe(
      "https://www.instagram.com/reel/C5xY123/",
    );
    expect(normalizeSocialUrl("https://youtu.be/abc123DEF?si=bar")).toBe(
      "https://www.youtube.com/watch?v=abc123DEF",
    );
  });
});

describe("parseImportFileContent", () => {
  it("extracts links from Instagram saved JSON and deduplicates existing recipes", () => {
    const json = JSON.stringify({
      saved_saved_media: [
        {
          title: "Crispy Garlic Tofu",
          string_map_data: {
            "Saved on": {
              href: "https://www.instagram.com/reel/C5xY123abc/?igsh=test",
            },
          },
        },
        {
          title: "Existing Chili Noodles",
          string_map_data: {
            "Saved on": {
              href: "https://www.instagram.com/reel/chilioilnoodles",
            },
          },
        },
      ],
    });

    const result = parseImportFileContent(json, "saved_posts.json", [
      "https://www.instagram.com/reel/chilioilnoodles",
    ]);

    expect(result.totalFound).toBe(2);
    expect(result.duplicateCount).toBe(1);
    expect(result.links).toHaveLength(1);
    expect(result.links[0]?.normalizedUrl).toBe("https://www.instagram.com/reel/C5xY123abc/");
    expect(result.links[0]?.hintTitle).toBe("Crispy Garlic Tofu");
  });

  it("extracts YouTube and Pinterest links from HTML exports", () => {
    const html = `
      <html><body>
        <a href="https://www.youtube.com/shorts/teriyaki123">Chicken Teriyaki</a>
        <a href="https://www.pinterest.com/pin/9876543210/">Mango Lassi</a>
        <a href="https://example.com/unrelated">Ignore me</a>
      </body></html>
    `;
    const result = parseImportFileContent(html, "saved.html", []);
    expect(result.totalFound).toBe(2);
    expect(result.links.map((l) => l.platform)).toEqual(["youtube", "pinterest"]);
  });
});

describe("extractSharedRecipeInput", () => {
  it("extracts URL embedded inside share_text along with surrounding caption notes", () => {
    const shared = extractSharedRecipeInput({
      share_text: "Crispy garlic ramen! https://www.instagram.com/reel/C9abcXYZ/?igsh=123",
      share_title: "Garlic Ramen",
    });

    expect(shared).not.toBeNull();
    expect(shared?.platform).toBe("instagram");
    expect(shared?.normalizedUrl).toBe("https://www.instagram.com/reel/C9abcXYZ/");
    expect(shared?.notes).toBe("Crispy garlic ramen!");
    expect(shared?.hintTitle).toBe("Garlic Ramen");
  });

  it("extracts direct share_url from YouTube or Pinterest", () => {
    const shared = extractSharedRecipeInput({
      share_url: "https://youtube.com/shorts/teriyaki123",
    });
    expect(shared?.platform).toBe("youtube");
    expect(shared?.normalizedUrl).toBe("https://www.youtube.com/shorts/teriyaki123");
  });

  it("returns null for unsupported URLs", () => {
    expect(
      extractSharedRecipeInput({
        share_url: "https://example.com/blog/pasta",
      }),
    ).toBeNull();
  });
});

import type { Recipe } from "./recipes";
import {
  buildAutoCollections,
  filterRecipesForRandomizer,
  findDuplicateRecipe,
  parseStepTimeSegments,
  scaleIngredientText,
  scoreRecipesByPantry,
} from "./power-features";
import { groupShoppingItems, mapIngredientCategory } from "./shopping-list";

const SAMPLE_RECIPES: Recipe[] = [
  {
    id: "r1",
    user_id: null,
    source_url: "https://www.youtube.com/shorts/teriyaki",
    platform: "youtube",
    title: "Japanese Chicken Teriyaki",
    thumbnail_url: null,
    cuisine: ["Japanese"],
    meal_type: ["Dinner"],
    prep_time_minutes: 25,
    difficulty: "Easy",
    equipment: ["Skillet"],
    dietary_tags: ["Dairy-free"],
    instructions: ["Sear chicken for 6–7 minutes.", "Simmer 4 minutes."],
    flavor_profile: "Sweet & savory",
    raw_text: null,
    sync_status: "synced",
    created_at: "2026-01-04T12:00:00.000Z",
    recipe_ingredients: [
      {
        id: "i1",
        recipe_id: "r1",
        canonical_name: "chicken",
        display_text: "500g chicken",
        category: "Protein",
      },
      {
        id: "i2",
        recipe_id: "r1",
        canonical_name: "soy sauce",
        display_text: "3 tbsp soy sauce",
        category: "Pantry",
      },
      {
        id: "i3",
        recipe_id: "r1",
        canonical_name: "rice",
        display_text: "2 cups rice",
        category: "Grain",
      },
    ],
  },
  {
    id: "r2",
    user_id: null,
    source_url: "https://www.instagram.com/reel/chilioilnoodles",
    platform: "instagram",
    title: "Spicy Chili Oil Noodles",
    thumbnail_url: null,
    cuisine: ["Chinese"],
    meal_type: ["Lunch"],
    prep_time_minutes: 15,
    difficulty: "Easy",
    equipment: ["Pot"],
    dietary_tags: ["Vegetarian"],
    instructions: ["Boil 10 mins."],
    flavor_profile: "Spicy & numbing",
    raw_text: null,
    sync_status: "synced",
    created_at: "2026-01-03T12:00:00.000Z",
    recipe_ingredients: [
      {
        id: "i4",
        recipe_id: "r2",
        canonical_name: "noodles",
        display_text: "200g noodles",
        category: "Grain",
      },
      {
        id: "i5",
        recipe_id: "r2",
        canonical_name: "garlic",
        display_text: "4 cloves garlic",
        category: "Produce",
      },
      {
        id: "i6",
        recipe_id: "r2",
        canonical_name: "soy sauce",
        display_text: "2 tbsp soy sauce",
        category: "Pantry",
      },
    ],
  },
];

describe("scoreRecipesByPantry", () => {
  it("scores and sorts recipes by pantry ingredient match percentage", () => {
    const scored = scoreRecipesByPantry(SAMPLE_RECIPES, ["Chicken", "Soy Sauce", "Rice"]);
    expect(scored[0]?.recipe.id).toBe("r1");
    expect(scored[0]?.matchPercent).toBe(100);
    expect(scored[0]?.missingIngredients).toEqual([]);
    expect(scored[1]?.recipe.id).toBe("r2");
    expect(scored[1]?.matchPercent).toBe(33);
    expect(scored[1]?.missingIngredients).toEqual(["noodles", "garlic"]);
  });
});

describe("buildAutoCollections & duplicate detection", () => {
  it("creates speed (< 20 mins), cuisine, and main ingredient collections", () => {
    const folders = buildAutoCollections(SAMPLE_RECIPES);
    const titles = folders.map((f) => f.title);
    expect(titles).toContain("Quick Meals (< 20 mins)");
    expect(titles).toContain("Japanese");
    expect(titles).toContain("Chinese");
    expect(titles).toContain("Chicken");
    expect(titles).toContain("Noodles & Pasta");
  });

  it("detects duplicate URLs and near-identical titles", () => {
    const urlDup = findDuplicateRecipe(SAMPLE_RECIPES, {
      url: "https://youtu.be/teriyaki?si=share",
    });
    expect(urlDup?.reason).toBe("url");
    expect(urlDup?.recipe.id).toBe("r1");

    const titleDup = findDuplicateRecipe(SAMPLE_RECIPES, {
      url: "https://www.instagram.com/reel/newrepost123/",
      title: "Easy Homemade Japanese Chicken Teriyaki Recipe",
    });
    expect(titleDup?.reason).toBe("title");
    expect(titleDup?.recipe.id).toBe("r1");
  });
});

describe("scaleIngredientText & parseStepTimeSegments", () => {
  it("scales whole numbers, fractions, mixed numbers, and ranges cleanly", () => {
    expect(scaleIngredientText("500g chicken", 0.5)).toBe("250g chicken");
    expect(scaleIngredientText("1/2 cup thick yogurt", 2)).toBe("1 cup thick yogurt");
    expect(scaleIngredientText("1 1/2 tbsp soy sauce", 2)).toBe("3 tbsp soy sauce");
    expect(scaleIngredientText("2-3 cloves garlic", 2)).toBe("4-6 cloves garlic");
  });

  it("extracts clickable duration mentions in seconds", () => {
    const segs = parseStepTimeSegments("Sear for 6–7 minutes, then chill 2 hours.");
    const timeSegs = segs.filter((s) => s.type === "time");
    expect(timeSegs).toHaveLength(2);
    expect(timeSegs[0]?.seconds).toBe(420);
    expect(timeSegs[1]?.seconds).toBe(7200);
  });
});

describe("shopping list categorization & randomizer", () => {
  it("maps and groups ingredients into grocery aisles", () => {
    expect(mapIngredientCategory("Produce", "garlic")).toBe("Produce");
    expect(mapIngredientCategory("Protein", "chicken")).toBe("Protein");
    expect(mapIngredientCategory("Dairy", "mascarpone")).toBe("Dairy");
    expect(mapIngredientCategory("Grain", "rice")).toBe("Pantry & Spices");

    const grouped = groupShoppingItems([
      {
        id: "1",
        recipeId: "r1",
        recipeTitle: "Japanese Chicken Teriyaki",
        canonicalName: "chicken",
        displayText: "500g chicken",
        category: "Protein",
        checked: false,
        addedAt: "2026-01-01",
      },
    ]);
    expect(grouped.Protein).toHaveLength(1);
    expect(grouped.Produce).toHaveLength(0);
  });

  it("filters randomizer candidates by mood and cuisine", () => {
    expect(
      filterRecipesForRandomizer(SAMPLE_RECIPES, { mood: "quick", cuisine: "all" }),
    ).toHaveLength(1);
    expect(
      filterRecipesForRandomizer(SAMPLE_RECIPES, { mood: "any", cuisine: "Japanese" }).map(
        (r) => r.id,
      ),
    ).toEqual(["r1"]);
  });
});

import { encodeRecipeMeta, parseRecipeMeta, stripRecipeMeta } from "./companion-meta";
import { countPlannedMeals, createEmptyMealPlan } from "./meal-plan";
import { parseCookingVoiceCommand } from "./voice-commands";

describe("companion metadata (nutrition & cooking journal)", () => {
  it("encodes, parses, and strips metadata cleanly from raw_text", () => {
    const raw = "Original recipe caption here.";
    const encoded = encodeRecipeMeta(raw, {
      nutrition: { calories: 480, protein_g: 36, carbs_g: 42, fat_g: 18, servings: 2 },
      journal: {
        cooked: true,
        rating: 5,
        notes: "Added extra chili flakes, 10/10",
        updatedAt: "2026-11-22T00:00:00.000Z",
      },
    });

    expect(stripRecipeMeta(encoded)).toBe("Original recipe caption here.");
    const parsed = parseRecipeMeta(encoded);
    expect(parsed.nutrition?.calories).toBe(480);
    expect(parsed.nutrition?.protein_g).toBe(36);
    expect(parsed.journal?.cooked).toBe(true);
    expect(parsed.journal?.rating).toBe(5);
    expect(parsed.journal?.notes).toContain("chili flakes");
  });
});

describe("meal planner & voice commands", () => {
  it("counts planned meals across Mon-Sun slots", () => {
    const plan = createEmptyMealPlan();
    expect(countPlannedMeals(plan)).toBe(0);
    plan.Mon.dinner = {
      recipeId: "r1",
      recipeTitle: "Japanese Chicken Teriyaki",
      thumbnailUrl: null,
      prepTimeMinutes: 25,
    };
    plan.Wed.lunch = {
      recipeId: "r2",
      recipeTitle: "Spicy Chili Oil Noodles",
      thumbnailUrl: null,
      prepTimeMinutes: 15,
    };
    expect(countPlannedMeals(plan)).toBe(2);
  });

  it("recognizes next, back, and read step voice commands", () => {
    expect(parseCookingVoiceCommand("Next step please")).toBe("next");
    expect(parseCookingVoiceCommand("go back")).toBe("back");
    expect(parseCookingVoiceCommand("read step")).toBe("read");
    expect(parseCookingVoiceCommand("timer sounds good")).toBeNull();
  });
});

import {
  extractInnertubeConfig,
  extractPlaylistVideosAndContinuation,
  parseYoutubeDataApiPlaylistItemsPage,
} from "./playlist-parser";

describe("YouTube multi-page playlist parser", () => {
  it("extracts >100 playlist videos and continuation tokens across pages without duplicates", () => {
    const page1Renderers = Array.from({ length: 100 }, (_, i) => ({
      playlistVideoRenderer: {
        videoId: `vid_${String(i).padStart(4, "0")}`,
        title: { runs: [{ text: `Recipe Video ${i + 1}` }] },
      },
    }));

    const ytInitialData = {
      contents: {
        twoColumnBrowseResultsRenderer: {
          tabs: [
            {
              tabRenderer: {
                content: {
                  sectionListRenderer: {
                    contents: [
                      {
                        itemSectionRenderer: {
                          contents: [
                            {
                              playlistVideoListRenderer: {
                                contents: [
                                  ...page1Renderers,
                                  {
                                    continuationItemRenderer: {
                                      continuationEndpoint: {
                                        continuationCommand: {
                                          token: "4qmFsgPage2Token123",
                                        },
                                      },
                                    },
                                  },
                                ],
                              },
                            },
                          ],
                        },
                      },
                    ],
                  },
                },
              },
            },
          ],
        },
      },
    };

    const page1 = extractPlaylistVideosAndContinuation(ytInitialData);
    expect(page1.videos).toHaveLength(100);
    expect(page1.videos[0]?.title).toBe("Recipe Video 1");
    expect(page1.videos[99]?.videoId).toBe("vid_0099");
    expect(page1.continuationToken).toBe("4qmFsgPage2Token123");

    const browsePage2 = {
      onResponseReceivedActions: [
        {
          appendContinuationItemsAction: {
            continuationItems: [
              // Duplicate from page 1 should be ignored on merge
              {
                playlistVideoRenderer: {
                  videoId: "vid_0099",
                  title: { simpleText: "Recipe Video 100" },
                },
              },
              ...Array.from({ length: 55 }, (_, i) => ({
                playlistVideoRenderer: {
                  videoId: `vid_${String(100 + i).padStart(4, "0")}`,
                  title: { simpleText: `Recipe Video ${101 + i}` },
                },
              })),
            ],
          },
        },
      ],
    };

    const page2 = extractPlaylistVideosAndContinuation(browsePage2);
    expect(page2.videos).toHaveLength(56);
    expect(page2.continuationToken).toBeNull();

    const mergedIds = new Set([...page1.videos, ...page2.videos].map((v) => v.videoId));
    expect(mergedIds.size).toBe(155);
  });

  it("parses INNERTUBE_API_KEY and INNERTUBE_CLIENT_VERSION from playlist HTML", () => {
    const html = `<script>ytcfg.set({"INNERTUBE_API_KEY":"AIzaSyDummyKeyValue1234567890abcd","INNERTUBE_CLIENT_VERSION":"2.20260401.01.00"});</script>`;
    const cfg = extractInnertubeConfig(html);
    expect(cfg.apiKey).toBe("AIzaSyDummyKeyValue1234567890abcd");
    expect(cfg.clientVersion).toBe("2.20260401.01.00");
  });

  it("parses YouTube Data API v3 playlistItems pages, follows nextPageToken, and skips unavailable items", () => {
    const page1 = parseYoutubeDataApiPlaylistItemsPage({
      nextPageToken: "CAoQAA",
      items: [
        ...Array.from({ length: 50 }, (_, i) => ({
          snippet: {
            title: `API Recipe ${i + 1}`,
            resourceId: { kind: "youtube#video", videoId: `apiVid_${String(i).padStart(4, "0")}` },
            thumbnails: {
              high: {
                url: `https://i.ytimg.com/vi/apiVid_${String(i).padStart(4, "0")}/hqdefault.jpg`,
              },
            },
          },
        })),
        {
          snippet: {
            title: "Private video",
            resourceId: { kind: "youtube#video", videoId: "priv_0001" },
            thumbnails: {},
          },
        },
        {
          snippet: {
            title: "Deleted video",
            resourceId: { kind: "youtube#video", videoId: "del_0002" },
            thumbnails: {},
          },
        },
      ],
    });

    expect(page1.videos).toHaveLength(50);
    expect(page1.skippedUnavailable).toBe(2);
    expect(page1.nextPageToken).toBe("CAoQAA");
    expect(page1.videos[0]).toEqual({
      videoId: "apiVid_0000",
      url: "https://www.youtube.com/watch?v=apiVid_0000",
      title: "API Recipe 1",
      thumbnailUrl: "https://i.ytimg.com/vi/apiVid_0000/hqdefault.jpg",
    });

    const page2 = parseYoutubeDataApiPlaylistItemsPage({
      items: [
        {
          snippet: {
            title: "Unsafe Thumb Recipe",
            resourceId: { kind: "youtube#video", videoId: "apiVid_0050" },
            thumbnails: {
              high: { url: "javascript:alert(1)" },
            },
          },
        },
      ],
    });

    expect(page2.videos).toHaveLength(1);
    expect(page2.nextPageToken).toBeNull();
    expect(page2.videos[0]?.thumbnailUrl).toBe("https://i.ytimg.com/vi/apiVid_0050/hqdefault.jpg");
  });
});

import {
  findMatchingVaultRecipesForPairing,
  formatRecipeShareText,
  matchesQuickMood,
  needsRecipeReview,
  parseStepWithInlineMeasurements,
} from "./power-features";

describe("Upgrade Pack 3 power features", () => {
  it("flags uncategorized or blank-recipe videos for review", () => {
    expect(needsRecipeReview(SAMPLE_RECIPES[0]!)).toBe(false);

    const blankShort: Recipe = {
      ...SAMPLE_RECIPES[0]!,
      id: "blank-1",
      title: "Mystery Short",
      cuisine: ["Uncategorized"],
      instructions: [],
      flavor_profile: "Recipe not detected in video (vlog or non-recipe clip)",
      recipe_ingredients: [],
    };
    expect(needsRecipeReview(blankShort)).toBe(true);
  });

  it("matches quick mood filters accurately", () => {
    expect(matchesQuickMood(SAMPLE_RECIPES[0]!, "must_try", { mustTry: true })).toBe(true);
    expect(matchesQuickMood(SAMPLE_RECIPES[0]!, "must_try", { mustTry: false })).toBe(false);
    expect(matchesQuickMood(SAMPLE_RECIPES[1]!, "under_15")).toBe(true);
    expect(matchesQuickMood(SAMPLE_RECIPES[0]!, "under_15")).toBe(false);
    expect(matchesQuickMood(SAMPLE_RECIPES[0]!, "high_protein")).toBe(true);

    const desiRecipe: Recipe = {
      ...SAMPLE_RECIPES[0]!,
      id: "desi-1",
      title: "Crispy Paneer Tikka Chaat",
      cuisine: ["Indian"],
      meal_type: ["Snack"],
    };
    expect(matchesQuickMood(desiRecipe, "street_food_desis")).toBe(true);

    const dessertRecipe: Recipe = {
      ...SAMPLE_RECIPES[0]!,
      id: "sweet-1",
      title: "Mango Tres Leches Cake",
      cuisine: ["Fusion"],
      meal_type: ["Dessert"],
      flavor_profile: "Sweet & creamy",
    };
    expect(matchesQuickMood(dessertRecipe, "sweet_cravings")).toBe(true);
  });

  it("highlights inline measurements, scales them, preserves timers, and annotates unmeasured ingredients", () => {
    const segs = parseStepWithInlineMeasurements(
      "Heat 2 tbsp oil, sear chicken for 6–7 minutes, then add 200g paneer.",
      SAMPLE_RECIPES[0]!.recipe_ingredients,
      2,
    );

    const measures = segs.filter((s) => s.type === "measurement");
    const timers = segs.filter((s) => s.type === "time");

    expect(measures.map((m) => m.text)).toContain("4 tbsp oil");
    expect(measures.map((m) => m.text)).toContain("400g paneer");

    const chickenSeg = measures.find((m) => m.text.toLowerCase() === "chicken");
    expect(chickenSeg?.amountHint).toBe("1000g");

    expect(timers).toHaveLength(1);
    expect(timers[0]?.seconds).toBe(420);
  });

  it("formats clean recipe share text and matches vault side dishes for pairings", () => {
    const text = formatRecipeShareText(SAMPLE_RECIPES[0]!, 2);
    expect(text).toContain("*Japanese Chicken Teriyaki*");
    expect(text).toContain("- 1000g chicken");
    expect(text).toContain("1. Sear chicken for 6–7 minutes.");
    expect(text).toContain("https://www.youtube.com/shorts/teriyaki");

    const chutneyRecipe: Recipe = {
      ...SAMPLE_RECIPES[1]!,
      id: "side-1",
      title: "Mint Cilantro Green Chutney",
      cuisine: ["Indian"],
    };
    const matches = findMatchingVaultRecipesForPairing(
      [...SAMPLE_RECIPES, chutneyRecipe],
      { name: "Mint Cilantro Chutney", keywords: ["mint", "chutney"] },
      "desi-1",
    );
    expect(matches.map((m) => m.id)).toEqual(["side-1"]);
  });
});

import { resolveImportCandidateUrl } from "./import-parsers";

describe("Pinterest relative links, regional domains & board extraction", () => {
  it("resolves relative /pin/... paths and regional domains cleanly", () => {
    expect(resolveImportCandidateUrl("/pin/1234567890/")).toBe(
      "https://www.pinterest.com/pin/1234567890/",
    );
    expect(normalizeSocialUrl("/pin/1234567890/?invite_code=abc")).toBe(
      "https://www.pinterest.com/pin/1234567890/",
    );
    expect(
      normalizeSocialUrl("https://in.pinterest.com/pin/crispy-paneer--9876543210/?mt=login"),
    ).toBe("https://www.pinterest.com/pin/9876543210/");
    expect(normalizeSocialUrl("https://pin.it/4AbCdEf?utm_source=ig")).toBe(
      "https://pin.it/4AbCdEf",
    );
  });

  it("extracts relative /pin/, regional links, and board names from Pinterest HTML exports", () => {
    const html = `
      <html>
        <body>
          <h1>Saved</h1>
          <h2>Food</h2>
          <a href="/pin/111222333444/">Garlic Butter Paneer</a>
          <a href="https://in.pinterest.com/pin/555666777888/">Masala Chai</a>
          <a href="https://pin.it/2XyzAbc">Quick Mango Lassi</a>
          <h2>Outfits</h2>
          <a href="/pin/999888777666/">Linen Summer Dress</a>
        </body>
      </html>
    `;

    const result = parseImportFileContent(html, "pinterest_saved.html", [
      "https://www.pinterest.com/pin/555666777888/",
    ]);

    expect(result.totalFound).toBe(4);
    expect(result.duplicateCount).toBe(1);
    expect(result.links).toHaveLength(3);
    expect(result.links.map((l) => l.normalizedUrl)).toEqual([
      "https://www.pinterest.com/pin/111222333444/",
      "https://pin.it/2XyzAbc",
      "https://www.pinterest.com/pin/999888777666/",
    ]);
    expect(result.links[0]?.boardName).toBe("Food");
    expect(result.links[2]?.boardName).toBe("Outfits");
    expect(result.boards).toEqual([
      { name: "Food", count: 3, newCount: 2 },
      { name: "Outfits", count: 1, newCount: 1 },
    ]);
  });

  it("extracts pins and board names from Pinterest pins.json exports", () => {
    const pinsJson = JSON.stringify([
      {
        id: "444555666777",
        title: "Chili Oil Ramen",
        url: "/pin/444555666777/",
        board: { name: "Food" },
      },
      {
        id: "888999000111",
        title: "Minimalist Living Room",
        board_name: "Home Decor",
        link: "https://example.com/decor-article",
      },
    ]);

    const result = parseImportFileContent(pinsJson, "pins.json", []);
    expect(result.totalFound).toBe(2);
    expect(result.links[0]?.normalizedUrl).toBe("https://www.pinterest.com/pin/444555666777/");
    expect(result.links[0]?.boardName).toBe("Food");
    expect(result.links[1]?.normalizedUrl).toBe("https://www.pinterest.com/pin/888999000111/");
    expect(result.links[1]?.boardName).toBe("Home Decor");
    expect(result.boards.map((b) => b.name).sort()).toEqual(["Food", "Home Decor"]);
  });
});
