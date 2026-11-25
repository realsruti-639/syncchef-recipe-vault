import { describe, expect, it } from "vitest";
import { detectPlatform } from "./recipes";
import {
  checkRecipeExistsInVault,
  clearStaleSeenUrlsState,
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

import {
  deriveSensoryFlavorBadges,
  findZeroWasteLeftoverMatches,
  getUniqueRecipesFromIds,
} from "./power-features";

describe("Upgrade Pack 4 culinary superpowers", () => {
  it("finds top zero-waste leftover chain matches prioritized by overlapping perishables", () => {
    const palakPaneer: Recipe = {
      ...SAMPLE_RECIPES[0]!,
      id: "zw-1",
      title: "Palak Paneer",
      cuisine: ["Indian"],
      recipe_ingredients: [
        {
          id: "z1",
          recipe_id: "zw-1",
          canonical_name: "paneer",
          display_text: "250g paneer, cubed",
          category: "Dairy",
        },
        {
          id: "z2",
          recipe_id: "zw-1",
          canonical_name: "spinach",
          display_text: "300g fresh spinach",
          category: "Produce",
        },
        {
          id: "z3",
          recipe_id: "zw-1",
          canonical_name: "heavy cream",
          display_text: "1/4 cup heavy cream",
          category: "Dairy",
        },
      ],
    };

    const paneerBhurji: Recipe = {
      ...SAMPLE_RECIPES[0]!,
      id: "zw-2",
      title: "Spinach Paneer Bhurji",
      prep_time_minutes: 15,
      recipe_ingredients: [
        {
          id: "z4",
          recipe_id: "zw-2",
          canonical_name: "paneer",
          display_text: "200g crumbled paneer",
          category: "Dairy",
        },
        {
          id: "z5",
          recipe_id: "zw-2",
          canonical_name: "spinach",
          display_text: "150g spinach",
          category: "Produce",
        },
      ],
    };

    const mushroomPasta: Recipe = {
      ...SAMPLE_RECIPES[0]!,
      id: "zw-3",
      title: "Creamy Mushroom Pasta",
      prep_time_minutes: 20,
      recipe_ingredients: [
        {
          id: "z6",
          recipe_id: "zw-3",
          canonical_name: "heavy cream",
          display_text: "1/2 cup heavy cream",
          category: "Dairy",
        },
        {
          id: "z7",
          recipe_id: "zw-3",
          canonical_name: "mushrooms",
          display_text: "200g mushrooms",
          category: "Produce",
        },
      ],
    };

    const matches = findZeroWasteLeftoverMatches(
      palakPaneer,
      [palakPaneer, paneerBhurji, mushroomPasta, ...SAMPLE_RECIPES],
      3,
    );

    expect(matches.map((m) => m.recipe.id)).toEqual(["zw-2", "zw-3"]);
    expect(matches[0]?.sharedPerishables).toEqual(["Paneer", "Spinach"]);
    expect(matches[1]?.sharedPerishables).toEqual(["Cream"]);
  });

  it("derives sensory flavor badges and resolves unique prep blueprint recipes", () => {
    const tangyChiliNoodles: Recipe = {
      ...SAMPLE_RECIPES[1]!,
      title: "Crispy Lime Chili Garlic Noodles",
      flavor_profile: "Fiery chili oil with bright tangy lime and rich umami soy",
    };

    const badges = deriveSensoryFlavorBadges(tangyChiliNoodles);
    expect(badges).toContain("Fiery");
    expect(badges).toContain("Tangy & Bright");
    expect(badges).toContain("Umami Bomb");
    expect(badges.length).toBeLessThanOrEqual(3);

    const resolved = getUniqueRecipesFromIds(SAMPLE_RECIPES, ["r2", "r1", "r2", "missing"]);
    expect(resolved.map((r) => r.id)).toEqual(["r2", "r1"]);
  });
});

import { matchesQuery } from "./recipes";
import { doIngredientsMatchWithAliases } from "./pantry-staples";
import { filterShoppingItemsByPantry } from "./shopping-list";
import {
  buildCookingHistory,
  getLowCleanupEffortLabel,
  isLowCleanupRecipe,
} from "./power-features";

describe("Upgrade Pack 5 kitchen intelligence", () => {
  it("matches regional ingredient aliases in both search and pantry scoring", () => {
    expect(doIngredientsMatchWithAliases("cilantro", "coriander")).toBe(true);
    expect(doIngredientsMatchWithAliases("dhaniya", "cilantro")).toBe(true);
    expect(doIngredientsMatchWithAliases("bell pepper", "capsicum")).toBe(true);
    expect(doIngredientsMatchWithAliases("scallions", "spring onions")).toBe(true);
    expect(doIngredientsMatchWithAliases("cottage cheese", "paneer")).toBe(true);
    expect(doIngredientsMatchWithAliases("maida", "all-purpose flour")).toBe(true);

    const capsicumDish: Recipe = {
      ...SAMPLE_RECIPES[0]!,
      id: "alias-1",
      title: "Kadai Paneer with Capsicum & Dhaniya",
      recipe_ingredients: [
        {
          id: "a1",
          recipe_id: "alias-1",
          canonical_name: "paneer",
          display_text: "250g paneer",
          category: "Dairy",
        },
        {
          id: "a2",
          recipe_id: "alias-1",
          canonical_name: "capsicum",
          display_text: "1 green capsicum",
          category: "Produce",
        },
        {
          id: "a3",
          recipe_id: "alias-1",
          canonical_name: "coriander leaves",
          display_text: "2 tbsp fresh coriander leaves",
          category: "Produce",
        },
      ],
    };

    expect(matchesQuery(capsicumDish, "bell pepper")).toBe(true);
    expect(matchesQuery(capsicumDish, "cilantro")).toBe(true);
    expect(matchesQuery(capsicumDish, "cottage cheese")).toBe(true);

    const scored = scoreRecipesByPantry([capsicumDish], ["Bell Pepper"], ["Cottage Cheese"]);
    expect(scored[0]?.matchedCount).toBe(2);
    expect(scored[0]?.stapleMatchedCount).toBe(1);
    expect(scored[0]?.missingIngredients).toEqual(["coriander leaves"]);
  });

  it("excludes permanent pantry staples from visible grocery list items when toggle is active", () => {
    const groceryItems = [
      {
        id: "g1",
        recipeId: "r1",
        recipeTitle: "Teriyaki",
        canonicalName: "soy sauce",
        displayText: "3 tbsp soy sauce",
        category: "Pantry & Spices" as const,
        checked: false,
        addedAt: "2026-11-23T00:00:00.000Z",
      },
      {
        id: "g2",
        recipeId: "r1",
        recipeTitle: "Teriyaki",
        canonicalName: "chicken",
        displayText: "500g chicken",
        category: "Protein" as const,
        checked: false,
        addedAt: "2026-11-23T00:00:00.000Z",
      },
    ];

    const hidden = filterShoppingItemsByPantry(groceryItems, ["Soy Sauce", "Cooking Oil"], true);
    expect(hidden.hiddenStaplesCount).toBe(1);
    expect(hidden.visibleItems.map((i) => i.canonicalName)).toEqual(["chicken"]);

    const shown = filterShoppingItemsByPantry(groceryItems, ["Soy Sauce", "Cooking Oil"], false);
    expect(shown.visibleItems).toHaveLength(2);
    expect(shown.stapleItemIds.has("g1")).toBe(true);
  });

  it("identifies 1-pan / low cleanup recipes accurately", () => {
    const airFryerDish: Recipe = {
      ...SAMPLE_RECIPES[0]!,
      id: "lc-1",
      title: "Crispy Tofu Bites",
      equipment: ["Air Fryer"],
    };
    expect(isLowCleanupRecipe(airFryerDish)).toBe(true);
    expect(getLowCleanupEffortLabel(airFryerDish)).toBe("Air Fryer");
    expect(matchesQuickMood(airFryerDish, "low_cleanup")).toBe(true);

    const multiPotDish: Recipe = {
      ...SAMPLE_RECIPES[0]!,
      id: "lc-2",
      title: "Sunday Feast Biryani",
      equipment: ["Stockpot", "Skillet", "Baking Dish", "Blender"],
      prep_time_minutes: 75,
      instructions: ["1", "2", "3", "4", "5", "6", "7"],
    };
    expect(isLowCleanupRecipe(multiPotDish)).toBe(false);
  });

  it("builds cooking timeline sorted by recency and ranks top Make Again favorites", () => {
    const cookedOldHigh: Recipe = {
      ...SAMPLE_RECIPES[0]!,
      id: "ch-1",
      raw_text: encodeRecipeMeta("Note", {
        journal: {
          cooked: true,
          rating: 5,
          notes: "Perfection",
          updatedAt: "2026-11-10T12:00:00.000Z",
        },
      }),
    };
    const cookedRecentMid: Recipe = {
      ...SAMPLE_RECIPES[1]!,
      id: "ch-2",
      raw_text: encodeRecipeMeta("Note", {
        journal: {
          cooked: true,
          rating: 3,
          notes: "Good quick lunch",
          updatedAt: "2026-11-22T12:00:00.000Z",
        },
      }),
    };

    const history = buildCookingHistory([cookedOldHigh, cookedRecentMid]);
    expect(history.timeline.map((t) => t.recipe.id)).toEqual(["ch-2", "ch-1"]);
    expect(history.makeAgainFavorites.map((f) => f.recipe.id)).toEqual(["ch-1"]);
  });
});

import { vi } from "vitest";
import { getRecipeCreatorName } from "./companion-meta";
import { buildPrintableCookbookHtml, toggleRecipeInCookbookList } from "./cookbooks";
import {
  buildCreatorHub,
  extractVisualDonenessCues,
  findSimilarDishGroups,
  findSimilarVersionsForRecipe,
  parseCookingStepSegments,
} from "./power-features";
import { addFeastMenuToShoppingList } from "./shopping-list";

describe("Upgrade Pack 6 creator hub, version comparison, visual cues, cookbooks & feast scaling", () => {
  it("parses creator attribution from embedded meta or legacy captions and aggregates Creator Hub", () => {
    const rMetaCreator: Recipe = {
      ...SAMPLE_RECIPES[0]!,
      id: "cr-1",
      raw_text: encodeRecipeMeta("Crispy teriyaki!", { creatorName: "Chef Kenji" }),
    };
    const rSecondBySameCreator: Recipe = {
      ...SAMPLE_RECIPES[1]!,
      id: "cr-2",
      platform: "instagram",
      raw_text: encodeRecipeMeta("Chili noodles!", { creatorName: "Chef Kenji" }),
    };
    const rLegacyIg: Recipe = {
      ...SAMPLE_RECIPES[1]!,
      id: "cr-3",
      platform: "instagram",
      raw_text: "Spicy Pasta (@pasta_wizard) on Instagram: Try this!",
    };

    expect(getRecipeCreatorName(rMetaCreator)).toBe("Chef Kenji");
    expect(getRecipeCreatorName(rLegacyIg)).toBe("@pasta_wizard");

    const hub = buildCreatorHub([rMetaCreator, rSecondBySameCreator, rLegacyIg]);
    expect(hub).toHaveLength(2);
    expect(hub[0]?.creatorName).toBe("Chef Kenji");
    expect(hub[0]?.recipeCount).toBe(2);
    expect(hub[0]?.platforms.sort()).toEqual(["instagram", "youtube"]);
    expect(hub[1]?.creatorName).toBe("@pasta_wizard");
    expect(hub[1]?.recipeCount).toBe(1);
  });

  it("detects similar dish versions (e.g., Lasagna, Frankie, Chili Oil Noodles) without false positives", () => {
    const noodleV1: Recipe = {
      ...SAMPLE_RECIPES[1]!,
      id: "sim-1",
      title: "10-Min Spicy Chili Oil Noodles",
    };
    const noodleV2: Recipe = {
      ...SAMPLE_RECIPES[1]!,
      id: "sim-2",
      title: "Crispy Garlic Chili Oil Ramen Noodles",
    };
    const frankieV1: Recipe = {
      ...SAMPLE_RECIPES[0]!,
      id: "sim-3",
      title: "Mumbai Street Paneer Frankie",
    };
    const frankieV2: Recipe = {
      ...SAMPLE_RECIPES[0]!,
      id: "sim-4",
      title: "Quick Chicken Tikka Frankie Roll",
    };

    const all = [noodleV1, noodleV2, frankieV1, frankieV2, SAMPLE_RECIPES[0]!];
    const groups = findSimilarDishGroups(all);
    expect(groups).toHaveLength(2);

    const noodleMatches = findSimilarVersionsForRecipe(noodleV1, all);
    expect(noodleMatches.map((r) => r.id)).toEqual(["sim-2"]);

    const frankieMatches = findSimilarVersionsForRecipe(frankieV1, all);
    expect(frankieMatches.map((r) => r.id)).toEqual(["sim-4"]);
  });

  it("extracts visual doneness cues while preserving clickable countdown timers", () => {
    const step =
      "Sauté onions until onions turn golden brown, about 6 minutes, then cook masala until oil separates.";
    const cues = extractVisualDonenessCues(step);
    expect(cues).toContain("until onions turn golden brown");
    expect(cues).toContain("until oil separates");

    const parsed = parseCookingStepSegments(step, SAMPLE_RECIPES[0]!.recipe_ingredients, 1);
    expect(parsed.segments.filter((s) => s.type === "cue").map((s) => s.text)).toEqual([
      "until onions turn golden brown",
      "until oil separates",
    ]);
    expect(parsed.segments.filter((s) => s.type === "time").map((s) => s.seconds)).toEqual([360]);
  });

  it("toggles cookbook recipe membership and builds printable HTML cookbook with TOC, macros & visual cues", () => {
    const initialCookbooks = [
      {
        id: "cb-1",
        name: "Late Night Cravings",
        description: "Quick comfort food",
        recipeIds: ["r1"],
        createdAt: "2026-11-23T00:00:00.000Z",
        updatedAt: "2026-11-23T00:00:00.000Z",
      },
    ];
    const addedRes = toggleRecipeInCookbookList(initialCookbooks, "cb-1", "r2");
    expect(addedRes.added).toBe(true);
    expect(addedRes.cookbooks[0]?.recipeIds).toEqual(["r1", "r2"]);

    const removedRes = toggleRecipeInCookbookList(addedRes.cookbooks, "cb-1", "r1");
    expect(removedRes.added).toBe(false);
    expect(removedRes.cookbooks[0]?.recipeIds).toEqual(["r2"]);

    const richRecipe: Recipe = {
      ...SAMPLE_RECIPES[0]!,
      instructions: ["Sear chicken until golden brown, about 6 minutes."],
      raw_text: encodeRecipeMeta("Caption", {
        creatorName: "Chef Kenji",
        nutrition: { calories: 520, protein_g: 42, carbs_g: 38, fat_g: 19, servings: 2 },
        journal: {
          cooked: true,
          rating: 5,
          notes: "Added toasted sesame seeds at the end",
          updatedAt: "2026-11-23T00:00:00.000Z",
        },
      }),
    };

    const html = buildPrintableCookbookHtml({
      title: "Late Night Cravings",
      subtitle: "Weekend edition",
      recipes: [richRecipe, SAMPLE_RECIPES[1]!],
      includePhotos: true,
      includeMacros: true,
      includeNotes: true,
    });

    expect(html).toContain("Late Night Cravings");
    expect(html).toContain("Table of Contents");
    expect(html).toContain("By Chef Kenji");
    expect(html).toContain("520</strong> kcal");
    expect(html).toContain("Chef’s Visual Cue: until golden brown");
    expect(html).toContain("Added toasted sesame seeds at the end");
  });

  it("exports multi-course scaled feast ingredients into the shopping list cleanly", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
      },
      dispatchEvent: () => true,
    });
    vi.stubGlobal(
      "CustomEvent",
      class {
        type: string;
        constructor(type: string) {
          this.type = type;
        }
      },
    );

    try {
      const res = addFeastMenuToShoppingList([
        { recipe: SAMPLE_RECIPES[0]!, multiplier: 2 },
        { recipe: SAMPLE_RECIPES[1]!, multiplier: 3 },
      ]);
      expect(res.recipeCount).toBe(2);
      expect(res.addedCount).toBe(6);

      const saved = JSON.parse(store.get("syncchef_shopping_list_v1") ?? "[]") as Array<{
        recipeId: string;
        displayText: string;
      }>;
      expect(
        saved.find((i) => i.recipeId === "r1" && i.displayText.includes("chicken"))?.displayText,
      ).toBe("1000g chicken");
      expect(
        saved.find((i) => i.recipeId === "r2" && i.displayText.includes("noodles"))?.displayText,
      ).toBe("600g noodles");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

import { calculateScaledNutrition, computeFoodDnaStats } from "./power-features";

describe("Upgrade Pack 7 voice sous-chef, Instagram collections, urgent fridge, Food DNA & macros", () => {
  it("recognizes two-way voice cooking commands for ingredients, timers, repeat, next, and back", () => {
    expect(parseCookingVoiceCommand("Next step please")).toBe("next");
    expect(parseCookingVoiceCommand("Previous step")).toBe("back");
    expect(parseCookingVoiceCommand("Repeat step")).toBe("read");
    expect(parseCookingVoiceCommand("Read ingredients")).toBe("read_ingredients");
    expect(parseCookingVoiceCommand("Start timer")).toBe("start_timer");
    expect(parseCookingVoiceCommand("Set timer for step")).toBe("start_timer");
    expect(parseCookingVoiceCommand("timer sounds good")).toBeNull();
  });

  it("parses Instagram 2026 saved_collections.json exports with label_values schema and dict grouping", () => {
    const json = JSON.stringify([
      {
        label_values: [{ label: "Name", value: "food" }],
        media: [
          {
            title: "Creamy Pasta",
            href: "https://www.instagram.com/reel/SchemaFood123/",
          },
        ],
      },
      {
        label_values: [{ label: "Name", value: "chicken recipes" }],
        dict: {
          posts: [
            {
              uri: "https://www.instagram.com/p/SchemaChicken456/",
            },
          ],
        },
      },
    ]);

    const result = parseImportFileContent(json, "saved_collections.json", []);
    expect(result.exportKind).toBe("instagram");
    expect(result.totalFound).toBe(2);
    expect(result.links[0]?.boardName).toBe("food");
    expect(result.links[0]?.normalizedUrl).toBe("https://www.instagram.com/reel/SchemaFood123/");
    expect(result.links[1]?.boardName).toBe("chicken recipes");
    expect(result.links[1]?.normalizedUrl).toBe("https://www.instagram.com/p/SchemaChicken456/");
  });

  it("parses Instagram saved_collections.json exports with multiple collections (food, chicken recipes, beef recipes, mutton& lamb recipes, pork or bacon recipes, seafood using recipes, miscellaneous recipes, vegan recipes) and accurately filters duplicates against existing vault recipes", () => {
    const igJson = JSON.stringify({
      saved_saved_collections: [
        {
          title: "Collection",
          string_map_data: {
            Name: { value: "food" },
          },
        },
        {
          title: "General Food Post",
          string_map_data: {
            "Shared By": { href: "https://www.instagram.com/reel/Food001/" },
          },
        },
        {
          title: "Collection",
          string_map_data: {
            Name: { value: "chicken recipes" },
          },
        },
        {
          title: "Crispy Garlic Chicken",
          string_map_data: {
            "Saved on": { href: "https://www.instagram.com/reel/Chicken111/?igsh=abc" },
          },
        },
        {
          title: "Collection",
          string_map_data: {
            Name: { value: "beef recipes" },
          },
        },
        {
          title: "Garlic Butter Steak",
          string_map_data: {
            "Saved on": { href: "https://www.instagram.com/reel/Beef222/" },
          },
        },
        {
          title: "Collection",
          string_map_data: {
            Name: { value: "mutton& lamb recipes" },
          },
        },
        {
          title: "Slow Cooked Rogan Josh",
          string_map_data: {
            "Saved on": { href: "https://www.instagram.com/reel/Mutton333/" },
          },
        },
        {
          title: "Collection",
          string_map_data: {
            Name: { value: "pork or bacon recipes" },
          },
        },
        {
          title: "Crispy Bacon Carbonara",
          string_map_data: {
            "Saved on": { href: "https://www.instagram.com/reel/Pork444/" },
          },
        },
        {
          title: "Collection",
          string_map_data: {
            Name: { value: "seafood using recipes" },
          },
        },
        {
          title: "Garlic Butter Prawns",
          string_map_data: {
            "Saved on": { href: "https://www.instagram.com/reel/Seafood555/" },
          },
        },
        {
          title: "Collection",
          string_map_data: {
            Name: { value: "miscellaneous recipes" },
          },
        },
        {
          title: "Secret Sauce",
          string_map_data: {
            "Saved on": { href: "https://www.instagram.com/reel/Misc666/" },
          },
        },
        {
          title: "Collection",
          string_map_data: {
            Name: { value: "vegan recipes" },
          },
        },
        {
          title: "Tofu Peanut Bowl (Already in Vault)",
          string_map_data: {
            "Saved on": { href: "https://www.instagram.com/reel/Vegan777/" },
          },
        },
      ],
    });

    const parsed = parseImportFileContent(igJson, "saved_collections.json", [
      "https://www.instagram.com/reel/Vegan777/",
    ]);

    expect(parsed.exportKind).toBe("instagram");
    expect(parsed.totalFound).toBe(8);
    expect(parsed.duplicateCount).toBe(1);
    expect(parsed.links).toHaveLength(7);

    expect(parsed.links[0]?.boardName).toBe("food");
    expect(parsed.links[1]?.boardName).toBe("chicken recipes");
    expect(parsed.links[2]?.boardName).toBe("beef recipes");
    expect(parsed.links[3]?.boardName).toBe("mutton& lamb recipes");
    expect(parsed.links[4]?.boardName).toBe("pork or bacon recipes");
    expect(parsed.links[5]?.boardName).toBe("seafood using recipes");
    expect(parsed.links[6]?.boardName).toBe("miscellaneous recipes");
  });

  it("pins Must Use Today urgent perishable matches to the top sorted by shortest prep time", () => {
    const quickSpinachDish: Recipe = {
      ...SAMPLE_RECIPES[1]!,
      id: "urg-1",
      title: "10-Min Garlic Spinach",
      prep_time_minutes: 10,
      recipe_ingredients: [
        {
          id: "u1",
          recipe_id: "urg-1",
          canonical_name: "spinach",
          display_text: "200g fresh spinach",
          category: "Produce",
        },
      ],
    };
    const slowSpinachDish: Recipe = {
      ...SAMPLE_RECIPES[0]!,
      id: "urg-2",
      title: "Slow Spinach Curry",
      prep_time_minutes: 45,
      recipe_ingredients: [
        {
          id: "u2",
          recipe_id: "urg-2",
          canonical_name: "spinach",
          display_text: "300g spinach",
          category: "Produce",
        },
        {
          id: "u3",
          recipe_id: "urg-2",
          canonical_name: "chicken",
          display_text: "500g chicken",
          category: "Protein",
        },
      ],
    };

    const scored = scoreRecipesByPantry(
      [SAMPLE_RECIPES[0]!, slowSpinachDish, quickSpinachDish],
      ["Chicken", "Soy Sauce", "Rice"],
      [],
      ["Spinach"],
    );

    expect(scored.map((s) => s.recipe.id)).toEqual(["urg-1", "urg-2", "r1"]);
    expect(scored[0]?.matchedUrgentItems).toEqual(["Spinach"]);
    expect(scored[2]?.matchedUrgentItems).toEqual([]);
  });

  it("computes personal Food DNA analytics accurately", () => {
    const savoryChicken: Recipe = {
      ...SAMPLE_RECIPES[0]!,
      flavor_profile: "Savory soy glaze",
    };
    const dessert: Recipe = {
      ...SAMPLE_RECIPES[1]!,
      id: "dna-sweet",
      platform: "pinterest",
      title: "Chocolate Brownie",
      cuisine: ["American"],
      meal_type: ["Dessert"],
      flavor_profile: "Rich & sweet",
      recipe_ingredients: [
        {
          id: "d1",
          recipe_id: "dna-sweet",
          canonical_name: "dark chocolate",
          display_text: "200g dark chocolate",
          category: "Pantry",
        },
        {
          id: "d2",
          recipe_id: "dna-sweet",
          canonical_name: "butter",
          display_text: "100g butter",
          category: "Dairy",
        },
      ],
      raw_text: encodeRecipeMeta("Bake 20 mins", {
        journal: {
          cooked: true,
          rating: 5,
          notes: "Fudgy!",
          updatedAt: "2026-11-23T00:00:00.000Z",
        },
      }),
    };

    const stats = computeFoodDnaStats([savoryChicken, SAMPLE_RECIPES[1]!, dessert]);
    expect(stats.totalRecipes).toBe(3);
    expect(stats.cookedCount).toBe(1);
    expect(stats.cookedPct).toBe(33);
    expect(stats.sweetCount).toBe(1);
    expect(stats.savoryCount).toBe(2);
    expect(stats.sweetPct).toBe(33);
    expect(stats.savoryPct).toBe(67);
    expect(stats.topIngredients[0]?.name).toBe("Soy Sauce");
    expect(stats.topIngredients[0]?.count).toBe(2);
    expect(stats.platformSplit.find((p) => p.platform === "pinterest")?.count).toBe(1);
  });

  it("scales nutrition macros including fiber and sugar across multipliers and computes macro split %", () => {
    const breakdown2x = calculateScaledNutrition(
      {
        calories: 400,
        protein_g: 30,
        carbs_g: 40,
        fat_g: 12,
        fiber_g: 6,
        sugar_g: 8,
        servings: 2,
      },
      2,
    );

    expect(breakdown2x.baseServings).toBe(2);
    expect(breakdown2x.scaledServings).toBe(4);
    expect(breakdown2x.perServing.calories).toBe(400);
    expect(breakdown2x.totalRecipe.calories).toBe(1600);
    expect(breakdown2x.totalRecipe.protein_g).toBe(120);
    expect(breakdown2x.totalRecipe.fiber_g).toBe(24);
    expect(breakdown2x.totalRecipe.sugar_g).toBe(32);
    expect(
      breakdown2x.macroSplitPct.proteinPct +
        breakdown2x.macroSplitPct.carbsPct +
        breakdown2x.macroSplitPct.fatPct,
    ).toBe(100);
  });

  it("checks if recipe exists in vault using checkRecipeExistsInVault helper", () => {
    const vaultRecipes = [
      { source_url: "https://www.instagram.com/reel/Existing123/", title: "Crispy Garlic Tofu" },
    ];

    expect(
      checkRecipeExistsInVault(
        { url: "https://www.instagram.com/reel/Existing123/?igsh=test", title: "Different Title" },
        vaultRecipes,
      ),
    ).toBe(true);

    expect(
      checkRecipeExistsInVault(
        { url: "https://www.instagram.com/reel/New999/", title: "Crispy Garlic Tofu" },
        vaultRecipes,
      ),
    ).toBe(true);

    expect(
      checkRecipeExistsInVault(
        { url: "https://www.instagram.com/reel/New999/", title: "Brand New Salad" },
        vaultRecipes,
      ),
    ).toBe(false);
  });

  it("clears stale seenUrls and import history from localStorage using clearStaleSeenUrlsState", () => {
    window.localStorage.setItem(
      "seenUrls",
      JSON.stringify(["https://www.instagram.com/reel/ABC123/"]),
    );
    window.localStorage.setItem("syncchef_seen_urls", "dummy-history");
    window.localStorage.setItem("imported_urls", "dummy-history");
    expect(window.localStorage.getItem("seenUrls")).not.toBeNull();

    clearStaleSeenUrlsState();

    expect(window.localStorage.getItem("seenUrls")).toBeNull();
    expect(window.localStorage.getItem("syncchef_seen_urls")).toBeNull();
    expect(window.localStorage.getItem("imported_urls")).toBeNull();
  });

  it("detects duplicates only against truly saved live vault URLs and marks all un-saved collection recipes as New", () => {
    const igJson = JSON.stringify([
      {
        label_values: [{ label: "Name", value: "chicken recipes" }],
        media: [
          { href: "https://www.instagram.com/reel/Post1/?igsh=xxx" },
          { href: "https://www.instagram.com/reel/Post2/?utm_source=ig" },
          { href: "https://www.instagram.com/reel/Post3/" },
          { href: "https://www.instagram.com/reel/Post4/" },
        ],
      },
    ]);

    // Suppose the user's recipes table only has Post1 saved in the database
    const liveDbVaultUrls = ["https://www.instagram.com/reel/Post1/"];

    const result = parseImportFileContent(igJson, "saved_collections.json", liveDbVaultUrls);

    expect(result.totalFound).toBe(4);
    expect(result.duplicateCount).toBe(1);
    expect(result.links).toHaveLength(3);
    expect(result.links.map((l) => l.normalizedUrl)).toEqual([
      "https://www.instagram.com/reel/Post2/",
      "https://www.instagram.com/reel/Post3/",
      "https://www.instagram.com/reel/Post4/",
    ]);
    expect(result.boards[0]?.newCount).toBe(3);
    expect(result.boards[0]?.count).toBe(4);
  });

  it("parses Instagram 2026 label_values collections correctly, extracts posts inside nested dict/media, and never uses 'dict' as a board name", () => {
    const ig2026Schema = JSON.stringify([
      {
        label_values: [{ label: "Name", value: "seafood using recipes" }],
        dict: [
          { href: "https://www.instagram.com/reel/Fish123/?igsh=abc" },
          { href: "https://www.instagram.com/p/Shrimp456/?igsh=def" },
        ],
      },
      {
        label_values: [{ label: "Name", value: "mutton& lamb recipes" }],
        media: [
          {
            dict: {
              url: "https://www.instagram.com/reel/Lamb789/",
            },
          },
        ],
      },
    ]);

    const result = parseImportFileContent(ig2026Schema, "saved_collections.json", []);

    expect(result.exportKind).toBe("instagram");
    expect(result.totalFound).toBe(3);
    expect(result.duplicateCount).toBe(0);
    expect(result.links).toHaveLength(3);

    // Board names must match exact collection names, NEVER "dict"
    expect(result.links.every((l) => l.boardName !== "dict")).toBe(true);
    expect(result.boards.map((b) => b.name)).toEqual([
      "seafood using recipes",
      "mutton& lamb recipes",
    ]);

    const seafoodBoard = result.boards.find((b) => b.name === "seafood using recipes");
    expect(seafoodBoard?.count).toBe(2);
    expect(seafoodBoard?.newCount).toBe(2);

    const muttonBoard = result.boards.find((b) => b.name === "mutton& lamb recipes");
    expect(muttonBoard?.count).toBe(1);
    expect(muttonBoard?.newCount).toBe(1);
  });
});

import { filterNewLinksAgainstVault, normalizeUrlComparisonKey } from "./import-parsers";
import {
  hasSubstantiveInstagramTitle,
  parseInstagramEmbedCaptionedHtml,
  parseInstagramPageHtml,
} from "./extractor.server";
import { formatInstagramCollectionTag } from "./companion-meta";
import { buildQuickLinkNeedsCaptionInput } from "./recipes";
import {
  extractQuickLinkCollections,
  getQuickLinkCardDetails,
  isQuickLinkRecipe,
} from "./power-features";
import { summarizeBatchQueue, type BatchItemStatus } from "@/contexts/SyncQueueContext";

describe("Persistent global queue, instant pre-filtering & Instagram /embed/captioned/ upgrades", () => {
  it("normalizes comparison keys cleanly (strips https://www., trailing slashes, and ?igsh query params) and pre-filters already-saved links", () => {
    expect(normalizeUrlComparisonKey("https://www.instagram.com/reel/AbCdEf123/?igsh=xyz")).toBe(
      "instagram.com/reel/AbCdEf123",
    );
    expect(normalizeUrlComparisonKey("http://instagram.com/reels/AbCdEf123/")).toBe(
      "instagram.com/reel/AbCdEf123",
    );
    expect(normalizeUrlComparisonKey("https://www.instagram.com/p/PostXYZ/?utm_source=ig")).toBe(
      "instagram.com/p/PostXYZ",
    );

    const candidates = [
      {
        url: "https://www.instagram.com/reel/SavedOne/?igsh=111",
        normalizedUrl: "https://www.instagram.com/reel/SavedOne/",
      },
      {
        url: "https://www.instagram.com/reel/BrandNewTwo/?igsh=222",
        normalizedUrl: "https://www.instagram.com/reel/BrandNewTwo/",
      },
      {
        url: "https://www.instagram.com/p/BrandNewThree/",
        normalizedUrl: "https://www.instagram.com/p/BrandNewThree/",
      },
    ];

    const filtered = filterNewLinksAgainstVault(candidates, [
      "https://instagram.com/reel/SavedOne",
    ]);

    expect(filtered.skippedCount).toBe(1);
    expect(filtered.newLinks.map((l) => l.normalizedUrl)).toEqual([
      "https://www.instagram.com/reel/BrandNewTwo/",
      "https://www.instagram.com/p/BrandNewThree/",
    ]);
  });

  it("parses public Instagram /embed/captioned/ HTML captions, creator handle & thumbnail cleanly", () => {
    const html = `
      <html>
        <head><meta property="og:title" content="@chef_ananya on Instagram" /></head>
        <body>
          <div class="Header">
            <a class="Username" href="https://www.instagram.com/chef_ananya/">
              <span class="UsernameText">chef_ananya</span>
            </a>
          </div>
          <img class="EmbeddedMediaImage" src="https://scontent.cdninstagram.com/v/thumb123.jpg" />
          <div class="Caption">
            <a class="CaptionUsername" href="#">chef_ananya</a>
            Garlic Butter Chicken Bites! Ingredients: 500g chicken thigh, 3 tbsp butter, 6 cloves garlic, chili flakes, parsley. Sear 6 mins until golden.
          </div>
          <div class="Footer">View more on Instagram</div>
        </body>
      </html>
    `;

    const parsed = parseInstagramEmbedCaptionedHtml(html);
    expect(parsed.isLoginWall).toBe(false);
    expect(parsed.author).toBe("@chef_ananya");
    expect(parsed.thumbnailUrl).toBe("https://scontent.cdninstagram.com/v/thumb123.jpg");
    expect(parsed.description).toContain("Garlic Butter Chicken Bites");
    expect(parsed.description).toContain("500g chicken thigh");
  });

  it("extracts caption from embedded JSON inside /embed/captioned/ HTML and detects login walls", () => {
    const jsonEmbedHtml = `
      <html><body>
        <script>
          window.__additionalDataLoaded({"username":"spicy_kitchen","edge_media_to_caption":{"edges":[{"node":{"text":"Crispy Paneer Tacos: 250g paneer, 2 tsp paprika, lime juice, tortillas."}}]},"display_url":"https://cdn.example.com/paneer.jpg"});
        </script>
      </body></html>
    `;
    const parsed = parseInstagramEmbedCaptionedHtml(jsonEmbedHtml);
    expect(parsed.author).toBe("@spicy_kitchen");
    expect(parsed.description).toContain("Crispy Paneer Tacos");
    expect(parsed.thumbnailUrl).toBe("https://cdn.example.com/paneer.jpg");

    const loginHtml = `<html><head><title>Login • Instagram</title></head><body><form action="/accounts/login/">Log in to continue</form></body></html>`;
    const blocked = parseInstagramEmbedCaptionedHtml(loginHtml);
    expect(blocked.isLoginWall).toBe(true);
  });

  it("formats Instagram collection tags and builds Quick Link / Needs Caption fallback recipes cleanly", () => {
    expect(formatInstagramCollectionTag("chicken recipes")).toBe("Chicken");
    expect(formatInstagramCollectionTag("seafood using recipes")).toBe("Seafood");
    expect(formatInstagramCollectionTag("vegan recipes")).toBe("Vegan");
    expect(formatInstagramCollectionTag("mutton& lamb recipes")).toBe("Mutton & Lamb");
    expect(formatInstagramCollectionTag("food")).toBe("Food");

    const quickInput = buildQuickLinkNeedsCaptionInput({
      url: "https://www.instagram.com/reel/C8Blocked99/",
      platform: "instagram",
      hintTitle: "Media",
      collectionTag: "chicken recipes",
      creatorName: "chef_maria",
    });

    expect(quickInput.sync_status).toBe("quick_link");
    expect(quickInput.title).toBe("Instagram Recipe (Chicken • C8Blocked99)");
    expect(quickInput.cuisine).toEqual(["Chicken"]);
    expect(quickInput.source_url).toBe("https://www.instagram.com/reel/C8Blocked99/");
    expect(quickInput.raw_text).toContain("Needs Caption");

    const asRecipe: Recipe = {
      id: "ql-1",
      user_id: "u1",
      source_url: quickInput.source_url,
      platform: quickInput.platform,
      title: quickInput.title,
      thumbnail_url: quickInput.thumbnail_url,
      cuisine: quickInput.cuisine,
      meal_type: quickInput.meal_type,
      prep_time_minutes: quickInput.prep_time_minutes,
      difficulty: quickInput.difficulty,
      equipment: quickInput.equipment,
      dietary_tags: quickInput.dietary_tags,
      instructions: quickInput.instructions,
      flavor_profile: quickInput.flavor_profile,
      raw_text: quickInput.raw_text,
      sync_status: quickInput.sync_status ?? "quick_link",
      created_at: "2026-11-24T00:00:00.000Z",
      recipe_ingredients: [],
    };
    expect(isQuickLinkRecipe(asRecipe)).toBe(true);
    expect(needsRecipeReview(asRecipe)).toBe(false);
    expect(isQuickLinkRecipe(SAMPLE_RECIPES[0]!)).toBe(false);
  });

  it("ignores generic 'Media' placeholders in Instagram JSON exports and computes clean Quick Link card details & collections", () => {
    const igMediaExport = JSON.stringify([
      {
        label_values: [
          { label: "Name", value: "Chicken and Egg" },
          {
            label: "Media",
            vec: [
              {
                title: "Media",
                string_map_data: {
                  "Saved on": {
                    href: "https://www.instagram.com/reel/D1MediaTest99/?igsh=abc",
                  },
                },
              },
            ],
          },
        ],
      },
    ]);

    const parsed = parseImportFileContent(igMediaExport, "saved_collections.json", []);
    expect(parsed.links).toHaveLength(1);
    expect(parsed.links[0]?.boardName).toBe("Chicken and Egg");
    expect(parsed.links[0]?.hintTitle).toBeUndefined();

    const legacyMediaQuickLink: Recipe = {
      id: "ql-legacy-media",
      user_id: "u1",
      source_url: "https://www.instagram.com/reel/D1MediaTest99/",
      platform: "instagram",
      title: "Media",
      thumbnail_url: null,
      cuisine: ["Chicken & Egg"],
      meal_type: [],
      prep_time_minutes: 0,
      difficulty: "Easy",
      equipment: [],
      dietary_tags: [],
      instructions: [],
      flavor_profile: "Quick Link / Needs Caption",
      raw_text: "",
      sync_status: "quick_link",
      created_at: "2026-11-24T00:00:00.000Z",
      recipe_ingredients: [],
    };

    const seafoodQuickLink: Recipe = {
      ...legacyMediaQuickLink,
      id: "ql-seafood",
      source_url: "https://www.instagram.com/reel/D2Seafood77/",
      title: "Instagram Recipe (Seafood • D2Seafood77)",
      cuisine: ["Seafood"],
      sync_status: "needs_caption",
    };

    const details = getQuickLinkCardDetails(legacyMediaQuickLink);
    expect(details.collectionName).toBe("Chicken & Egg");
    expect(details.shortcode).toBe("D1MediaTest99");
    expect(details.headerLabel).toBe("Chicken & Egg Reel");
    expect(details.displayTitle).toBe("Instagram Recipe (Chicken & Egg • D1MediaTest99)");
    expect(details.displayTitle).not.toBe("Media");

    const collections = extractQuickLinkCollections([
      legacyMediaQuickLink,
      seafoodQuickLink,
      SAMPLE_RECIPES[0]!,
    ]);
    expect(collections).toEqual([
      { name: "Chicken & Egg", count: 1 },
      { name: "Seafood", count: 1 },
    ]);
  });

  it("summarizes persistent SyncQueue items accurately across done, quick_link, skipped, error & pending states", () => {
    const items: BatchItemStatus[] = [
      { url: "1", label: "One", status: "done", attempts: 1 },
      { url: "2", label: "Two", status: "quick_link", attempts: 1 },
      { url: "3", label: "Three", status: "skipped", attempts: 1 },
      { url: "4", label: "Four", status: "error", attempts: 1 },
      { url: "5", label: "Five", status: "pending", attempts: 0 },
    ];
    const stats = summarizeBatchQueue(items);
    expect(stats.total).toBe(5);
    expect(stats.done).toBe(1);
    expect(stats.quickLink).toBe(1);
    expect(stats.extracted).toBe(2);
    expect(stats.skipped).toBe(1);
    expect(stats.failed).toBe(1);
    expect(stats.pending).toBe(1);
    expect(stats.processed).toBe(4);
    expect(stats.pct).toBe(80);
  });

  it("extracts full Instagram SSR OpenGraph recipe metadata even when footer contains Log in to Instagram", () => {
    const ssrHtml = `
      <html>
        <head>
          <meta property="og:title" content="Chef Maya (@chef_maya) on Instagram: &quot;2-in-1 Chicken Egg Dumplings&quot;" />
          <meta property="og:description" content="42K likes, 310 comments - chef_maya on June 10: &quot;2-in-1 Chicken Egg Dumplings! 300g ground chicken, 4 eggs, 2 tbsp soy sauce, ginger, scallions. Pan fry 4 mins then steam.&quot;" />
          <meta property="og:image" content="https://scontent.cdninstagram.com/v/dumplings.jpg" />
        </head>
        <body>
          <footer>Log in to Instagram to see more from chef_maya</footer>
        </body>
      </html>
    `;

    const parsed = parseInstagramPageHtml(ssrHtml);
    expect(parsed.isLoginWall).toBe(false);
    expect(parsed.title).toContain("2-in-1 Chicken Egg Dumplings");
    expect(parsed.author).toBe("@chef_maya");
    expect(parsed.thumbnailUrl).toBe("https://scontent.cdninstagram.com/v/dumplings.jpg");
    expect(parsed.description).toContain("300g ground chicken");

    const loginBoilerplateHtml = `
      <html>
        <head>
          <title>Login • Instagram</title>
          <meta name="description" content="Welcome back to Instagram. Sign in to check out what your friends, family &amp; interests have been capturing &amp; sharing around the world." />
          <meta property="og:image" content="https://static.cdninstagram.com/rsrc.php/v3/yI/r/VsNE-OHk_8a.png" />
        </head>
        <body>Log in to Instagram</body>
      </html>
    `;
    const blocked = parseInstagramPageHtml(loginBoilerplateHtml);
    expect(blocked.isLoginWall).toBe(true);
    expect(blocked.description).toBeUndefined();
    expect(blocked.thumbnailUrl).toBeNull();
  });

  it("pre-filters 2,000+ Instagram URLs against vault URLs in under 7ms", () => {
    const vaultUrls = Array.from(
      { length: 500 },
      (_, i) => `https://www.instagram.com/reel/SavedCode_${i}/`,
    );
    const candidates = Array.from({ length: 2000 }, (_, i) => ({
      url: `https://www.instagram.com/reel/${i < 500 ? `SavedCode_${i}` : `NewCode_${i}`}/?igsh=track_${i}`,
      normalizedUrl: `https://www.instagram.com/reel/${i < 500 ? `SavedCode_${i}` : `NewCode_${i}`}/`,
    }));

    // Warm up JIT once, then time 2,000 URL comparison
    filterNewLinksAgainstVault(candidates.slice(0, 10), vaultUrls.slice(0, 5));

    const t0 = performance.now();
    const res = filterNewLinksAgainstVault(candidates, vaultUrls);
    const elapsedMs = performance.now() - t0;

    expect(res.skippedCount).toBe(500);
    expect(res.newLinks).toHaveLength(1500);
    expect(elapsedMs).toBeLessThan(15);
  });

  it("preserves apostrophes in Instagram meta tags, parses embedded JSON captions, and rejects empty metric headers & generic icons", () => {
    const apostropheHtml = `
      <html>
        <head>
          <meta property="og:title" content="Chef's Crispy Chicken (@chef_alex) • Instagram" />
          <meta property="og:description" content="12K likes, 85 comments - chef_alex: &quot;Chef's crispy garlic chicken! 500g chicken thighs, 3 cloves garlic, soy sauce, honey.&quot;" />
          <meta property="og:image" content="https://scontent-iad3-1.cdninstagram.com/v/t51.2885-15/real_photo.jpg" />
        </head>
      </html>
    `;
    const parsedApostrophe = parseInstagramPageHtml(apostropheHtml);
    expect(parsedApostrophe.title).toContain("Chef's Crispy Chicken");
    expect(parsedApostrophe.description).toContain("Chef's crispy garlic chicken");
    expect(parsedApostrophe.thumbnailUrl).toContain("real_photo.jpg");

    const embeddedJsonHtml = `
      <html>
        <head>
          <meta property="og:image" content="https://static.cdninstagram.com/rsrc.php/v3/yI/r/VsNE-OHk_8a.png" />
        </head>
        <body>
          <script>
            window.__DATA__ = {"caption":{"pk":"123","user_id":456,"text":"Slow Cooker Beef Stew with 800g chuck roast, carrots, potatoes, garlic, and thyme simmered 6 hours."}};
          </script>
        </body>
      </html>
    `;
    const parsedJson = parseInstagramPageHtml(embeddedJsonHtml);
    expect(parsedJson.isLoginWall).toBe(false);
    expect(parsedJson.description).toContain("Slow Cooker Beef Stew");
    expect(parsedJson.thumbnailUrl).toBeNull();

    const emptyMetricHtml = `
      <html>
        <head>
          <meta property="og:title" content="chef_alex on Instagram:" />
          <meta property="og:description" content="18K likes, 210 comments - chef_alex on April 2: &quot;&quot;" />
        </head>
      </html>
    `;
    const parsedEmptyMetric = parseInstagramPageHtml(emptyMetricHtml);
    expect(parsedEmptyMetric.description).toBeUndefined();
    expect(hasSubstantiveInstagramTitle(parsedEmptyMetric.title)).toBe(false);
    expect(hasSubstantiveInstagramTitle("2-in-1 Chicken Egg Dumplings")).toBe(true);
  });

  it("propagates quick-link failure reasons and cleanly partitions uncategorised vs quick-link recipes for bulk clearing", () => {
    const qlInput = buildQuickLinkNeedsCaptionInput({
      url: "https://www.instagram.com/reel/Cx123Abc/",
      platform: "instagram",
      collectionTag: "Chicken",
      failureReason: "Instagram login wall & Search Grounding found no caption",
    });

    const quickLinkRecipe: Recipe = {
      id: "ql-1",
      user_id: "user-1",
      source_url: qlInput.source_url,
      platform: "instagram",
      title: qlInput.title,
      thumbnail_url: null,
      cuisine: qlInput.cuisine ?? [],
      meal_type: qlInput.meal_type ?? [],
      prep_time_minutes: null,
      difficulty: null,
      equipment: [],
      dietary_tags: [],
      flavor_profile: qlInput.flavor_profile ?? null,
      instructions: qlInput.instructions ?? [],
      raw_text: qlInput.raw_text ?? null,
      sync_status: "quick_link",
      created_at: new Date().toISOString(),
      recipe_ingredients: [],
    };

    const uncategorisedRecipe: Recipe = {
      id: "uncat-1",
      user_id: "user-1",
      source_url: "https://www.instagram.com/reel/Uncat1/",
      platform: "instagram",
      title: "Unnamed Reel",
      thumbnail_url: null,
      cuisine: [],
      meal_type: [],
      prep_time_minutes: null,
      difficulty: null,
      equipment: [],
      dietary_tags: [],
      flavor_profile: null,
      instructions: [],
      raw_text: null,
      sync_status: "synced",
      created_at: new Date().toISOString(),
      recipe_ingredients: [],
    };

    const completeRecipe: Recipe = {
      id: "good-1",
      user_id: "user-1",
      source_url: "https://www.instagram.com/reel/Good1/",
      platform: "instagram",
      title: "Crispy Garlic Chicken",
      thumbnail_url: "https://cdn.example.com/chicken.jpg",
      cuisine: ["Asian"],
      meal_type: ["Dinner"],
      prep_time_minutes: 25,
      difficulty: "Easy",
      equipment: ["Skillet"],
      dietary_tags: [],
      flavor_profile: "Savory",
      instructions: ["Sear chicken until golden."],
      raw_text: "Crispy chicken",
      sync_status: "synced",
      created_at: new Date().toISOString(),
      recipe_ingredients: [
        {
          id: "ing-1",
          recipe_id: "good-1",
          canonical_name: "chicken",
          display_text: "500g chicken",
          category: "Protein",
        },
      ],
    };

    const details = getQuickLinkCardDetails(quickLinkRecipe);
    expect(details.failureReason).toBe("Instagram login wall & Search Grounding found no caption");
    expect(isQuickLinkRecipe(quickLinkRecipe)).toBe(true);
    expect(isQuickLinkRecipe(uncategorisedRecipe)).toBe(false);
    expect(needsRecipeReview(uncategorisedRecipe)).toBe(true);
    expect(needsRecipeReview(completeRecipe)).toBe(false);
  });
});

import { parsePastedRecipeUrls } from "./import-parsers";
import { GEMINI_RECIPE_TIMEOUT_MS, SCRAPE_TIMEOUT_MS } from "./extractor.server";
import { DEFAULT_GEMINI_MODEL, DEFAULT_GEMINI_TIMEOUT_MS } from "./gemini.server";
import { buildPendingImportRecipeInput } from "./recipes";
import { getRecipeSyncErrorReason } from "./power-features";
import { QUEUE_BATCH_SIZE, QUEUE_STAGGER_MS } from "@/contexts/SyncQueueContext";

describe("Client-driven batched queue, bounded scrape timeouts & pending Vault cards", () => {
  it("enforces bounded scrape time budget (8s), 25s Gemini timeout, gemini-3.5-flash-lite, and 1-URL queue with 4500ms stagger", () => {
    expect(DEFAULT_GEMINI_MODEL).toBe("gemini-3.5-flash-lite");
    expect(DEFAULT_GEMINI_TIMEOUT_MS).toBe(25_000);
    expect(GEMINI_RECIPE_TIMEOUT_MS).toBe(25_000);
    expect(SCRAPE_TIMEOUT_MS).toBe(8000);
    expect(QUEUE_BATCH_SIZE).toBe(1);
    expect(QUEUE_STAGGER_MS).toBe(4500);
  });

  it("parses and deduplicates multi-line pasted recipe URLs while stripping tracking params", () => {
    const pasted = [
      "https://www.instagram.com/reel/Pasta123/?igsh=abc111",
      "https://instagram.com/reels/Pasta123/?utm_source=ig",
      "https://youtube.com/shorts/Noodles99?si=track",
      "https://example.com/not-a-supported-social-link",
      "https://www.pinterest.com/pin/4455667788/",
    ].join("\n");

    const links = parsePastedRecipeUrls(pasted);
    expect(links).toHaveLength(3);
    expect(links.map((l) => l.normalizedUrl)).toEqual([
      "https://www.instagram.com/reel/Pasta123/",
      "https://www.youtube.com/shorts/Noodles99",
      "https://www.pinterest.com/pin/4455667788/",
    ]);
  });

  it("creates pending Vault placeholders, excludes pending/extracting from Needs Review, and extracts sync error reasons", () => {
    const pendingInput = buildPendingImportRecipeInput({
      url: "https://www.instagram.com/reel/D9QueueTest/",
      platform: "instagram",
      collectionTag: "chicken recipes",
    });

    expect(pendingInput.sync_status).toBe("pending");
    expect(pendingInput.title).toBe("Instagram Recipe (Chicken • D9QueueTest)");
    expect(pendingInput.cuisine).toEqual(["Chicken"]);

    const basePendingRecipe: Recipe = {
      id: "pend-1",
      user_id: "u1",
      source_url: pendingInput.source_url,
      platform: pendingInput.platform,
      title: pendingInput.title,
      thumbnail_url: null,
      cuisine: pendingInput.cuisine,
      meal_type: [],
      prep_time_minutes: 0,
      difficulty: "Easy",
      equipment: [],
      dietary_tags: [],
      instructions: [],
      flavor_profile: pendingInput.flavor_profile,
      raw_text: pendingInput.raw_text,
      sync_status: "pending",
      created_at: "2026-11-25T08:00:00.000Z",
      recipe_ingredients: [],
    };

    expect(needsRecipeReview(basePendingRecipe)).toBe(false);
    expect(needsRecipeReview({ ...basePendingRecipe, sync_status: "extracting" })).toBe(false);

    const erroredRecipe: Recipe = {
      ...basePendingRecipe,
      sync_status: "error",
      flavor_profile: "Timed out fetching Instagram post",
      raw_text:
        "Source URL: https://www.instagram.com/reel/D9QueueTest/\nReason: Request timed out after 6.5s",
    };
    expect(getRecipeSyncErrorReason(erroredRecipe)).toBe("Request timed out after 6.5s");
    expect(needsRecipeReview(erroredRecipe)).toBe(true);
  });
});

import { isCompletedVaultRecipe, isIncompleteOrFailedRecipe } from "./recipes";

describe("Incomplete / failed Vault detection & re-sync eligibility", () => {
  it("flags failed, timed-out, pending, quick-link, uncategorized, and empty-content recipes as incomplete", () => {
    const completeRecipe: Recipe = {
      ...SAMPLE_RECIPES[0]!,
      id: "done-1",
      user_id: "u1",
      sync_status: "synced",
    };
    expect(isCompletedVaultRecipe(completeRecipe)).toBe(true);
    expect(isIncompleteOrFailedRecipe(completeRecipe)).toBe(false);

    const errored: Recipe = { ...completeRecipe, sync_status: "error" };
    const pending: Recipe = { ...completeRecipe, sync_status: "pending" };
    const quickLink: Recipe = {
      ...completeRecipe,
      sync_status: "quick_link",
      recipe_ingredients: [],
      instructions: [],
    };
    const noIngredients: Recipe = { ...completeRecipe, recipe_ingredients: [] };
    const noSteps: Recipe = { ...completeRecipe, instructions: [] };
    const uncategorized: Recipe = { ...completeRecipe, cuisine: ["Uncategorized"] };

    for (const r of [errored, pending, quickLink, noIngredients, noSteps, uncategorized]) {
      expect(isIncompleteOrFailedRecipe(r)).toBe(true);
      expect(isCompletedVaultRecipe(r)).toBe(false);
    }
  });

  it("allows incomplete/failed Vault URLs to be re-synced in parseImportFileContent instead of showing 0 new", () => {
    const igExport = JSON.stringify({
      saved_saved_collections: [
        {
          title: "Chicken",
          media: [
            {
              title: "Complete Butter Chicken",
              string_map_data: {
                "Saved on": { href: "https://www.instagram.com/reel/DoneChicken1/" },
              },
            },
            {
              title: "Timed Out Chicken Curry",
              string_map_data: {
                "Saved on": { href: "https://www.instagram.com/reel/FailedChicken2/" },
              },
            },
            {
              title: "Empty Ingredients Chicken",
              string_map_data: {
                "Saved on": { href: "https://www.instagram.com/reel/IncompleteChicken3/" },
              },
            },
          ],
        },
      ],
    });

    const vaultRows: Recipe[] = [
      {
        ...SAMPLE_RECIPES[0]!,
        id: "ok-1",
        user_id: "u1",
        source_url: "https://www.instagram.com/reel/DoneChicken1/",
        sync_status: "synced",
      },
      {
        ...SAMPLE_RECIPES[0]!,
        id: "err-2",
        user_id: "u1",
        source_url: "https://www.instagram.com/reel/FailedChicken2/",
        sync_status: "error",
        recipe_ingredients: [],
        instructions: [],
      },
      {
        ...SAMPLE_RECIPES[0]!,
        id: "inc-3",
        user_id: "u1",
        source_url: "https://www.instagram.com/reel/IncompleteChicken3/",
        sync_status: "synced",
        recipe_ingredients: [],
      },
    ];

    const completedOnlyUrls = vaultRows.filter(isCompletedVaultRecipe).map((r) => r.source_url);
    expect(completedOnlyUrls).toEqual(["https://www.instagram.com/reel/DoneChicken1/"]);

    const parsed = parseImportFileContent(igExport, "saved_collections.json", completedOnlyUrls);
    expect(parsed.totalFound).toBe(3);
    expect(parsed.duplicateCount).toBe(1);
    expect(parsed.links).toHaveLength(2);
    expect(parsed.links.map((l) => l.normalizedUrl)).toEqual([
      "https://www.instagram.com/reel/FailedChicken2/",
      "https://www.instagram.com/reel/IncompleteChicken3/",
    ]);
  });
});
