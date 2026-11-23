import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowLeftRight,
  BookOpen,
  Check,
  ChefHat,
  Clock,
  ExternalLink,
  Flame,
  Gauge,
  HeartPulse,
  Loader2,
  Play,
  Plus,
  Share2,
  ShoppingCart,
  Sparkles,
  Star,
  Timer,
  Utensils,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  recipeQuery,
  recipesQuery,
  saveRecipeJournal,
  saveRecipeMustTry,
  saveRecipeNutrition,
  updateRecipeAfterReExtract,
  useRecipeCompanionMeta,
  type Recipe,
} from "@/lib/recipes";
import {
  extractInstagramCode,
  extractPinterestPinId,
  extractYoutubeVideoId,
  isSafeHttpUrl,
} from "@/lib/import-parsers";
import {
  findMatchingVaultRecipesForPairing,
  formatRecipeShareText,
  formatTimerCountdown,
  needsRecipeReview,
  parseStepWithInlineMeasurements,
  scaleIngredientText,
} from "@/lib/power-features";
import { addRecipeToShoppingList } from "@/lib/shopping-list";
import {
  estimateRecipeNutritionFn,
  extractRecipeFn,
  suggestHealthyTwistFn,
  suggestIngredientSwapsFn,
  suggestPairingsFn,
} from "@/lib/sync-server-fns";
import type {
  DishPairingSuggestion,
  HealthyTwistResult,
  IngredientSubstituteOption,
} from "@/lib/extractor.server";
import { PlatformBadge } from "@/components/PlatformBadge";
import { ShoppingListDrawer } from "@/components/ShoppingListDrawer";
import { CookingTimersBar, type CookingTimerInstance } from "@/components/CookingTimersBar";
import { HandsFreeCookingView } from "@/components/HandsFreeCookingView";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/recipes/$id")({
  head: () => ({
    meta: [
      { title: "Recipe — SyncChef" },
      {
        name: "description",
        content: "Ingredients, steps, AI swaps, nutrition, and hands-free cooking mode.",
      },
      { property: "og:title", content: "Recipe — SyncChef" },
      { property: "og:description", content: "Ingredients, steps and cooking mode." },
    ],
  }),
  loader: async ({ context, params }) => {
    const r = await context.queryClient.ensureQueryData(recipeQuery(params.id));
    if (!r) throw notFound();
  },
  component: RecipePage,
});

const SERVING_SCALES = [0.5, 1, 2, 3] as const;

function getEmbedInfo(
  sourceUrl: string,
  platform: string,
): {
  embedUrl: string | null;
  isVertical: boolean;
} {
  if (platform === "youtube") {
    const videoId = extractYoutubeVideoId(sourceUrl);
    if (videoId) {
      return {
        embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}?rel=0`,
        isVertical: sourceUrl.includes("/shorts/"),
      };
    }
  }
  if (platform === "instagram") {
    const ig = extractInstagramCode(sourceUrl);
    if (ig) {
      return {
        embedUrl: `https://www.instagram.com/${ig.kind}/${ig.code}/embed/`,
        isVertical: ig.kind === "reel",
      };
    }
  }
  if (platform === "pinterest") {
    const pinId = extractPinterestPinId(sourceUrl);
    if (pinId) {
      return {
        embedUrl: `https://assets.pinterest.com/ext/embed.html?id=${pinId}`,
        isVertical: true,
      };
    }
  }
  return { embedUrl: null, isVertical: false };
}

function RecipePage() {
  const { id } = Route.useParams();
  const { data } = useSuspenseQuery(recipeQuery(id));
  const qc = useQueryClient();

  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [cooking, setCooking] = useState(false);
  const [scale, setScale] = useState<number>(1);
  const [timers, setTimers] = useState<CookingTimerInstance[]>([]);
  const [showEmbed, setShowEmbed] = useState(data?.platform === "youtube");

  // Feature 1: Swap Ingredient state
  const [swapCache, setSwapCache] = useState<Record<string, IngredientSubstituteOption[]>>({});
  const [swapLoadingId, setSwapLoadingId] = useState<string | null>(null);
  const [swapErrors, setSwapErrors] = useState<Record<string, string>>({});

  // Feature 2: On-demand Nutrition & Healthy Twist state
  const [nutritionBusy, setNutritionBusy] = useState(false);
  const [nutritionError, setNutritionError] = useState<string | null>(null);
  const attemptedNutritionRef = useRef<string | null>(null);

  const [twistBusy, setTwistBusy] = useState(false);
  const [twistResult, setTwistResult] = useState<HealthyTwistResult | null>(null);

  // Feature 4: Pairings & Sides state
  const [pairingsBusy, setPairingsBusy] = useState(false);
  const [pairingsResult, setPairingsResult] = useState<DishPairingSuggestion[] | null>(null);

  const invalidateRecipes = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["recipes"] });
  }, [qc]);

  if (!data) return null;

  return (
    <RecipeDetailContent
      recipe={data}
      checked={checked}
      setChecked={setChecked}
      cooking={cooking}
      setCooking={setCooking}
      scale={scale}
      setScale={setScale}
      timers={timers}
      setTimers={setTimers}
      showEmbed={showEmbed}
      setShowEmbed={setShowEmbed}
      swapCache={swapCache}
      setSwapCache={setSwapCache}
      swapLoadingId={swapLoadingId}
      setSwapLoadingId={setSwapLoadingId}
      swapErrors={swapErrors}
      setSwapErrors={setSwapErrors}
      nutritionBusy={nutritionBusy}
      setNutritionBusy={setNutritionBusy}
      nutritionError={nutritionError}
      setNutritionError={setNutritionError}
      attemptedNutritionRef={attemptedNutritionRef}
      twistBusy={twistBusy}
      setTwistBusy={setTwistBusy}
      twistResult={twistResult}
      setTwistResult={setTwistResult}
      pairingsBusy={pairingsBusy}
      setPairingsBusy={setPairingsBusy}
      pairingsResult={pairingsResult}
      setPairingsResult={setPairingsResult}
      invalidateRecipes={invalidateRecipes}
    />
  );
}

function RecipeDetailContent({
  recipe: data,
  checked,
  setChecked,
  cooking,
  setCooking,
  scale,
  setScale,
  timers,
  setTimers,
  showEmbed,
  setShowEmbed,
  swapCache,
  setSwapCache,
  swapLoadingId,
  setSwapLoadingId,
  swapErrors,
  setSwapErrors,
  nutritionBusy,
  setNutritionBusy,
  nutritionError,
  setNutritionError,
  attemptedNutritionRef,
  twistBusy,
  setTwistBusy,
  twistResult,
  setTwistResult,
  pairingsBusy,
  setPairingsBusy,
  pairingsResult,
  setPairingsResult,
  invalidateRecipes,
}: {
  recipe: Recipe;
  checked: Set<string>;
  setChecked: React.Dispatch<React.SetStateAction<Set<string>>>;
  cooking: boolean;
  setCooking: React.Dispatch<React.SetStateAction<boolean>>;
  scale: number;
  setScale: React.Dispatch<React.SetStateAction<number>>;
  timers: CookingTimerInstance[];
  setTimers: React.Dispatch<React.SetStateAction<CookingTimerInstance[]>>;
  showEmbed: boolean;
  setShowEmbed: React.Dispatch<React.SetStateAction<boolean>>;
  swapCache: Record<string, IngredientSubstituteOption[]>;
  setSwapCache: React.Dispatch<React.SetStateAction<Record<string, IngredientSubstituteOption[]>>>;
  swapLoadingId: string | null;
  setSwapLoadingId: React.Dispatch<React.SetStateAction<string | null>>;
  swapErrors: Record<string, string>;
  setSwapErrors: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  nutritionBusy: boolean;
  setNutritionBusy: React.Dispatch<React.SetStateAction<boolean>>;
  nutritionError: string | null;
  setNutritionError: React.Dispatch<React.SetStateAction<string | null>>;
  attemptedNutritionRef: React.MutableRefObject<string | null>;
  twistBusy: boolean;
  setTwistBusy: React.Dispatch<React.SetStateAction<boolean>>;
  twistResult: HealthyTwistResult | null;
  setTwistResult: React.Dispatch<React.SetStateAction<HealthyTwistResult | null>>;
  pairingsBusy: boolean;
  setPairingsBusy: React.Dispatch<React.SetStateAction<boolean>>;
  pairingsResult: DishPairingSuggestion[] | null;
  setPairingsResult: React.Dispatch<React.SetStateAction<DishPairingSuggestion[] | null>>;
  invalidateRecipes: () => void;
}) {
  const qc = useQueryClient();
  const { data: vaultRecipes = [] } = useQuery(recipesQuery);
  const meta = useRecipeCompanionMeta(data);

  // Feature 3: Personal Cooking Journal & Tweak Notes state
  const [notesDraft, setNotesDraft] = useState(meta.journal?.notes ?? "");
  const [journalSaving, setJournalSaving] = useState(false);
  const [mustTryBusy, setMustTryBusy] = useState(false);
  const [reExtracting, setReExtracting] = useState(false);

  useEffect(() => {
    setNotesDraft(meta.journal?.notes ?? "");
  }, [data.id, meta.journal?.notes]);

  const fetchNutrition = useCallback(async () => {
    if (data.recipe_ingredients.length === 0) return;
    setNutritionBusy(true);
    setNutritionError(null);
    try {
      const est = await estimateRecipeNutritionFn({
        data: {
          title: data.title,
          ingredients: data.recipe_ingredients.map((i) => i.display_text),
        },
      });
      await saveRecipeNutrition(data, est);
      invalidateRecipes();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not estimate nutrition.";
      setNutritionError(msg);
    } finally {
      setNutritionBusy(false);
    }
  }, [data, invalidateRecipes, setNutritionBusy, setNutritionError]);

  // Auto-calculate on-demand nutrition for existing recipes lacking stored macros
  useEffect(() => {
    if (meta.nutrition || data.recipe_ingredients.length === 0) return;
    if (attemptedNutritionRef.current === data.id) return;
    attemptedNutritionRef.current = data.id;
    void fetchNutrition();
  }, [
    attemptedNutritionRef,
    data.id,
    data.recipe_ingredients.length,
    fetchNutrition,
    meta.nutrition,
  ]);

  const steps = Array.isArray(data.instructions)
    ? (data.instructions as unknown[]).map(String)
    : [];
  const safeSourceUrl = isSafeHttpUrl(data.source_url) ? data.source_url : "#";
  const { embedUrl, isVertical } = getEmbedInfo(data.source_url, data.platform);

  const toggle = (k: string) =>
    setChecked((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });

  function startStepTimer(stepIndex: number, labelText: string, seconds: number) {
    const timerLabel = `Step ${stepIndex + 1} · ${labelText}`;
    const newTimer: CookingTimerInstance = {
      id: `${stepIndex}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      label: timerLabel,
      initialSeconds: seconds,
      remainingSeconds: seconds,
      running: true,
    };
    setTimers((prev) => [...prev, newTimer]);
    toast.success(`Started ${formatTimerCountdown(seconds)} timer for Step ${stepIndex + 1}`);
  }

  function handleAddToGroceryList() {
    if (data.recipe_ingredients.length === 0) {
      toast.info("No extracted ingredients to add yet.");
      return;
    }
    const res = addRecipeToShoppingList(data, scale);
    if (res.addedCount > 0) {
      toast.success(
        `Added ${res.addedCount} ingredients (${scale}x) from "${data.title}" to Shopping List`,
      );
    } else {
      toast.info("All ingredients from this recipe are already on your Shopping List");
    }
  }

  async function handleSwapIngredientOpen(
    ingId: string,
    displayText: string,
    canonicalName: string,
  ) {
    if (swapCache[ingId] || swapLoadingId === ingId) return;
    setSwapLoadingId(ingId);
    setSwapErrors((prev) => {
      const next = { ...prev };
      delete next[ingId];
      return next;
    });
    try {
      const res = await suggestIngredientSwapsFn({
        data: {
          dishTitle: data.title,
          cuisine: data.cuisine,
          ingredientDisplayText: displayText,
          canonicalName,
          dietaryTags: data.dietary_tags,
        },
      });
      setSwapCache((prev) => ({ ...prev, [ingId]: res.substitutes }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not load substitutes.";
      setSwapErrors((prev) => ({ ...prev, [ingId]: msg }));
    } finally {
      setSwapLoadingId(null);
    }
  }

  async function handleHealthyTwist() {
    setTwistBusy(true);
    try {
      const res = await suggestHealthyTwistFn({
        data: {
          title: data.title,
          ingredients: data.recipe_ingredients.map((i) => i.display_text),
          instructions: steps,
          dietaryTags: data.dietary_tags,
        },
      });
      setTwistResult(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not generate healthier twist.";
      toast.error(msg);
    } finally {
      setTwistBusy(false);
    }
  }

  async function handleSuggestPairings() {
    setPairingsBusy(true);
    try {
      const res = await suggestPairingsFn({
        data: {
          title: data.title,
          cuisine: data.cuisine,
          flavorProfile: data.flavor_profile ?? "",
          ingredients: data.recipe_ingredients.map((i) => i.canonical_name),
          dietaryTags: data.dietary_tags,
        },
      });
      setPairingsResult(res.pairings);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not generate pairing suggestions.";
      toast.error(msg);
    } finally {
      setPairingsBusy(false);
    }
  }

  async function handleShareRecipe() {
    const shareText = formatRecipeShareText(data, scale);
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({
          title: data.title,
          text: shareText,
        });
        return;
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          return;
        }
      }
    }

    try {
      await navigator.clipboard.writeText(shareText);
      toast.success("Recipe copied! Ready to paste into WhatsApp or Notes");
    } catch {
      toast.error("Could not copy recipe text to clipboard.");
    }
  }

  async function handleToggleMustTry() {
    if (mustTryBusy) return;
    setMustTryBusy(true);
    const nextState = !meta.mustTry;
    try {
      await saveRecipeMustTry(data, nextState);
      invalidateRecipes();
      toast.success(nextState ? "Added to your Must-Try Queue" : "Removed from Must-Try Queue");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update Must-Try Queue.");
    } finally {
      setMustTryBusy(false);
    }
  }

  async function handleDeepReExtract() {
    if (reExtracting) return;
    setReExtracting(true);
    try {
      const res = await extractRecipeFn({
        data: {
          url: data.source_url,
          hintTitle: data.title,
          forceDeepVideo: true,
        },
      });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      const updated = await updateRecipeAfterReExtract(data, res.recipe);
      qc.setQueryData<Recipe | null>(["recipes", updated.id], updated);
      qc.setQueryData<Recipe[]>(["recipes"], (prev = []) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      invalidateRecipes();
      toast.success(`Updated "${updated.title}" with deep video analysis!`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not re-extract recipe from video.");
    } finally {
      setReExtracting(false);
    }
  }

  async function updateJournal(patch: {
    cooked?: boolean;
    rating?: number | null;
    notes?: string;
  }) {
    setJournalSaving(true);
    try {
      const prev = meta.journal;
      await saveRecipeJournal(data, {
        cooked: patch.cooked ?? prev?.cooked ?? false,
        rating: patch.rating !== undefined ? patch.rating : (prev?.rating ?? null),
        notes: patch.notes !== undefined ? patch.notes : notesDraft,
        updatedAt: new Date().toISOString(),
      });
      invalidateRecipes();
    } finally {
      setJournalSaving(false);
    }
  }

  const isCooked = meta.journal?.cooked ?? false;
  const isMustTry = Boolean(meta.mustTry);
  const currentRating = meta.journal?.rating ?? null;
  const isNeedsReview = needsRecipeReview(data);

  return (
    <div className="min-h-screen pb-24">
      <div className="relative h-72 overflow-hidden bg-muted sm:h-96">
        {data.thumbnail_url && (
          <img
            src={data.thumbnail_url}
            alt={data.title}
            referrerPolicy="no-referrer"
            className="size-full object-cover"
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-background via-background/30 to-transparent" />
        <div className="absolute inset-x-4 top-4 flex items-center justify-between gap-2 sm:inset-x-6">
          <Link
            to="/vault"
            className="inline-flex items-center gap-1.5 rounded-full bg-card/95 px-3 py-1.5 text-sm font-medium shadow-card whitespace-nowrap"
          >
            <ArrowLeft className="size-4" /> Vault
          </Link>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={isMustTry ? "default" : "secondary"}
              disabled={mustTryBusy}
              onClick={() => void handleToggleMustTry()}
              className="rounded-full bg-card/95 text-foreground shadow-card hover:bg-card whitespace-nowrap data-[active=true]:bg-primary data-[active=true]:text-primary-foreground"
              data-active={isMustTry}
            >
              <Flame className={cn("size-3.5", isMustTry && "fill-current")} />
              {isMustTry ? "Must-Try" : "Queue"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => void handleShareRecipe()}
              className="rounded-full bg-card/95 text-foreground shadow-card hover:bg-card whitespace-nowrap"
            >
              <Share2 className="size-3.5" />
              Share Recipe
            </Button>
            <ShoppingListDrawer />
          </div>
        </div>
      </div>

      <main className="relative mx-auto -mt-24 max-w-4xl px-4 sm:px-6">
        <PlatformBadge platform={data.platform} />
        <h1 className="mt-3 text-4xl font-semibold sm:text-5xl">{data.title}</h1>
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          {data.cuisine.length > 0 && (
            <span className="font-medium text-accent">{data.cuisine.join(" · ")}</span>
          )}
          {data.dietary_tags.length > 0 && (
            <span className="text-primary">{data.dietary_tags.join(" · ")}</span>
          )}
          {data.prep_time_minutes != null && (
            <span className="flex items-center gap-1 text-muted-foreground tabular-nums">
              <Clock className="size-4" />
              {data.prep_time_minutes} min
            </span>
          )}
          {data.difficulty && (
            <span className="flex items-center gap-1 text-muted-foreground">
              <Gauge className="size-4" />
              {data.difficulty}
            </span>
          )}
        </div>
        {data.flavor_profile && (
          <p className="mt-3 font-display text-lg italic text-muted-foreground">
            {data.flavor_profile}
          </p>
        )}

        {/* Per-Serving Macros Header Bar & Healthier Twist CTA */}
        <section className="mt-5 flex flex-wrap items-center justify-between gap-4 rounded-2xl border bg-card p-4 shadow-card">
          {meta.nutrition ? (
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Est. Per Serving
                <span className="ml-1.5 font-normal lowercase">
                  ({meta.nutrition.servings} servings)
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-4 text-sm font-semibold tabular-nums">
                <span>{meta.nutrition.calories} kcal</span>
                <span className="text-muted-foreground">·</span>
                <span className="text-accent">{meta.nutrition.protein_g}g Protein</span>
                <span className="text-muted-foreground">·</span>
                <span>{meta.nutrition.carbs_g}g Carbs</span>
                <span className="text-muted-foreground">·</span>
                <span>{meta.nutrition.fat_g}g Fat</span>
              </div>
            </div>
          ) : nutritionBusy ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin text-primary" />
              <span>Calculating estimated per-serving macros with Gemini AI…</span>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>{nutritionError ?? "Per-serving nutrition estimate not loaded yet."}</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void fetchNutrition()}
                className="h-7 rounded-full px-2.5 text-xs text-primary"
              >
                Estimate Macros
              </Button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={twistBusy}
              onClick={() => void handleHealthyTwist()}
              className="shrink-0 rounded-full border-accent/35 bg-sage-soft/60 text-accent hover:bg-sage-soft"
            >
              {twistBusy ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" />
                  Optimizing…
                </>
              ) : (
                <>
                  <HeartPulse className="size-3.5" />
                  Healthy / High-Protein Twist
                </>
              )}
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pairingsBusy}
              onClick={() => void handleSuggestPairings()}
              className="shrink-0 rounded-full border-primary/35 bg-terracotta-soft/55 text-primary hover:bg-terracotta-soft"
            >
              {pairingsBusy ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" />
                  Pairing…
                </>
              ) : (
                <>
                  <Utensils className="size-3.5" />
                  Pairings &amp; Sides
                </>
              )}
            </Button>
          </div>
        </section>

        {isNeedsReview && (
          <section className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/35 bg-terracotta-soft/50 p-4 shadow-card">
            <div className="text-sm">
              <div className="font-semibold text-foreground">
                This video needs deeper recipe extraction
              </div>
              <p className="text-xs text-muted-foreground">
                Its caption was empty or incomplete. Analyze the spoken audio &amp; on-screen video
                frames directly with Gemini AI.
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              disabled={reExtracting}
              onClick={() => void handleDeepReExtract()}
              className="shrink-0 rounded-full"
            >
              {reExtracting ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" />
                  Analyzing video…
                </>
              ) : (
                <>
                  <Sparkles className="size-3.5" />✨ Re-Extract from Video
                </>
              )}
            </Button>
          </section>
        )}

        {twistResult && (
          <section className="mt-4 rounded-2xl border border-accent/30 bg-sage-soft/50 p-5 shadow-card">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-accent">
                  Healthy &amp; High-Protein Upgrade
                </div>
                <h3 className="mt-1 text-xl font-semibold text-foreground">
                  {twistResult.headline}
                </h3>
                <p className="mt-0.5 text-sm text-muted-foreground">{twistResult.macroImpact}</p>
              </div>
              <button
                type="button"
                onClick={() => setTwistResult(null)}
                className="rounded-full p-1 text-muted-foreground hover:bg-card hover:text-foreground"
                aria-label="Close healthy twist"
              >
                <X className="size-4" />
              </button>
            </div>
            {twistResult.swaps.length > 0 && (
              <ul className="mt-4 space-y-2.5">
                {twistResult.swaps.map((s, idx) => (
                  <li key={idx} className="rounded-xl border bg-card/90 p-3 text-sm">
                    <div className="font-medium text-foreground">
                      <span className="text-muted-foreground line-through">{s.original}</span>
                      {" → "}
                      <span className="text-accent">{s.upgraded}</span>
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">{s.reason}</p>
                  </li>
                ))}
              </ul>
            )}
            {twistResult.tip && (
              <p className="mt-3 text-xs font-medium text-foreground">
                Chef Tip:{" "}
                <span className="font-normal text-muted-foreground">{twistResult.tip}</span>
              </p>
            )}
          </section>
        )}

        {pairingsResult && (
          <section className="mt-4 rounded-2xl border border-primary/25 bg-terracotta-soft/40 p-5 shadow-card">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-primary">
                  What to Serve With This
                </div>
                <h3 className="mt-1 text-xl font-semibold text-foreground">
                  Recommended Pairings &amp; Sides
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setPairingsResult(null)}
                className="rounded-full p-1 text-muted-foreground hover:bg-card hover:text-foreground"
                aria-label="Close pairings"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              {pairingsResult.map((pairing, idx) => {
                const matches = findMatchingVaultRecipesForPairing(vaultRecipes, pairing, data.id);
                return (
                  <div
                    key={idx}
                    className="flex flex-col justify-between rounded-xl border bg-card p-3.5 text-sm shadow-sm"
                  >
                    <div>
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-accent">
                        {pairing.category}
                      </div>
                      <div className="mt-0.5 font-semibold text-foreground">{pairing.name}</div>
                      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                        {pairing.whyItWorks}
                      </p>
                    </div>

                    {matches.length > 0 && (
                      <div className="mt-3 space-y-1 border-t pt-2">
                        <div className="text-[11px] font-semibold text-primary">
                          Saved in your vault:
                        </div>
                        {matches.map((m) => (
                          <Link
                            key={m.id}
                            to="/recipes/$id"
                            params={{ id: m.id }}
                            className="block truncate rounded-md bg-sage-soft/75 px-2 py-1 text-xs font-medium text-accent transition hover:bg-sage-soft"
                          >
                            {m.title} →
                          </Link>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Hands-Free Cooking Mode Focus View */}
        {cooking && steps.length > 0 && (
          <div className="mt-6">
            <HandsFreeCookingView
              title={data.title}
              steps={steps}
              ingredients={data.recipe_ingredients}
              scale={scale}
              onStartTimer={startStepTimer}
              onExit={() => setCooking(false)}
            />
          </div>
        )}

        {/* Embedded Video Preview & Watch Original Video */}
        {!cooking && (
          <section className="mt-6 overflow-hidden rounded-2xl border bg-card p-4 shadow-card sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-medium">
                <Play className="size-4 text-primary" />
                <span>Original Video Preview</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {embedUrl && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="rounded-full"
                    onClick={() => setShowEmbed((prev) => !prev)}
                  >
                    {showEmbed ? "Show Cover Photo" : "Load Embedded Player"}
                  </Button>
                )}
                <Button asChild size="sm" className="rounded-full">
                  <a href={safeSourceUrl} target="_blank" rel="noopener noreferrer">
                    <ExternalLink /> Watch Original Video
                  </a>
                </Button>
              </div>
            </div>

            <div className="mt-4">
              {embedUrl && showEmbed ? (
                <div
                  className={cn(
                    "mx-auto overflow-hidden rounded-xl border bg-muted",
                    isVertical ? "aspect-[9/16] max-w-xs sm:max-w-sm" : "aspect-video w-full",
                  )}
                >
                  <iframe
                    src={embedUrl}
                    title={data.title}
                    className="size-full border-0"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    allowFullScreen
                    loading="lazy"
                  />
                </div>
              ) : data.thumbnail_url ? (
                <div className="relative overflow-hidden rounded-xl bg-muted">
                  <img
                    src={data.thumbnail_url}
                    alt={data.title}
                    referrerPolicy="no-referrer"
                    className="max-h-72 w-full object-cover"
                  />
                  {embedUrl && (
                    <button
                      type="button"
                      onClick={() => setShowEmbed(true)}
                      className="absolute inset-0 grid place-items-center bg-foreground/20 transition hover:bg-foreground/30"
                      aria-label="Play embedded video preview"
                    >
                      <span className="grid size-14 place-items-center rounded-full bg-card/95 text-primary shadow-lift">
                        <Play className="ml-0.5 size-6 fill-current" />
                      </span>
                    </button>
                  )}
                </div>
              ) : null}
            </div>
          </section>
        )}

        <div className="mt-8 grid gap-8 md:grid-cols-[1fr_1.5fr]">
          <div className="space-y-6">
            <section className="h-fit rounded-2xl border bg-card p-6 shadow-card">
              <div className="mb-4 flex items-baseline justify-between gap-2">
                <h2 className="text-2xl font-semibold">Ingredients</h2>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {checked.size}/{data.recipe_ingredients.length}
                </span>
              </div>

              {/* Live Serving Scaler */}
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b pb-3">
                <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Scale Servings
                </span>
                <div
                  className="inline-flex items-center rounded-lg bg-secondary/70 p-0.5"
                  role="group"
                  aria-label="Serving multiplier"
                >
                  {SERVING_SCALES.map((factor) => (
                    <button
                      key={factor}
                      type="button"
                      onClick={() => setScale(factor)}
                      className={cn(
                        "rounded-md px-2.5 py-1 text-xs font-semibold transition tabular-nums whitespace-nowrap",
                        scale === factor
                          ? "bg-card text-foreground shadow-sm"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {factor}x
                    </button>
                  ))}
                </div>
              </div>

              {data.recipe_ingredients.length ? (
                <ul className="space-y-3">
                  {data.recipe_ingredients.map((i) => {
                    const scaledText = scaleIngredientText(i.display_text, scale);
                    const cachedSwaps = swapCache[i.id];
                    const swapErr = swapErrors[i.id];
                    const loadingSwap = swapLoadingId === i.id;

                    return (
                      <li key={i.id} className="flex items-start justify-between gap-2">
                        <label className="flex flex-1 cursor-pointer items-start gap-3">
                          <Checkbox
                            checked={checked.has(i.id)}
                            onCheckedChange={() => toggle(i.id)}
                            className="mt-0.5"
                          />
                          <span
                            className={cn(
                              "text-sm transition",
                              checked.has(i.id) && "text-muted-foreground line-through",
                            )}
                          >
                            {scaledText}
                          </span>
                        </label>

                        {/* AI Ingredient Substitution Popover */}
                        <Popover
                          onOpenChange={(isOpen) => {
                            if (isOpen) {
                              void handleSwapIngredientOpen(i.id, scaledText, i.canonical_name);
                            }
                          }}
                        >
                          <PopoverTrigger asChild>
                            <button
                              type="button"
                              className="inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium text-muted-foreground transition hover:border-primary/40 hover:bg-terracotta-soft/50 hover:text-primary whitespace-nowrap"
                              title={`Find pantry substitutes for ${i.canonical_name}`}
                            >
                              <ArrowLeftRight className="size-3" />
                              <span>Swap</span>
                            </button>
                          </PopoverTrigger>
                          <PopoverContent align="end" className="w-80 space-y-2.5 p-4">
                            <div className="border-b pb-2">
                              <div className="text-xs font-semibold uppercase tracking-wider text-accent">
                                Pantry Substitutes
                              </div>
                              <div className="truncate text-sm font-medium text-foreground">
                                For {scaledText}
                              </div>
                            </div>

                            {loadingSwap ? (
                              <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
                                <Loader2 className="size-4 animate-spin text-primary" />
                                <span>Finding best swaps for {data.title}…</span>
                              </div>
                            ) : swapErr ? (
                              <p className="py-2 text-xs text-destructive">{swapErr}</p>
                            ) : cachedSwaps && cachedSwaps.length > 0 ? (
                              <ul className="space-y-2.5">
                                {cachedSwaps.map((sub, idx) => (
                                  <li
                                    key={idx}
                                    className="rounded-lg bg-secondary/50 p-2.5 text-xs"
                                  >
                                    <div className="flex items-baseline justify-between gap-2">
                                      <span className="font-semibold text-foreground">
                                        {sub.name}
                                      </span>
                                      <span className="font-medium text-primary">{sub.ratio}</span>
                                    </div>
                                    <p className="mt-1 text-muted-foreground">{sub.note}</p>
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <p className="py-2 text-xs text-muted-foreground">
                                No direct pantry substitutes found.
                              </p>
                            )}
                          </PopoverContent>
                        </Popover>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Ingredients will appear once this video is synced.
                </p>
              )}

              <div className="mt-5 border-t pt-4">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleAddToGroceryList}
                  className="w-full rounded-full"
                >
                  <Plus className="size-3.5" />
                  <ShoppingCart className="size-3.5" />
                  Add to Grocery List{scale !== 1 ? ` (${scale}x)` : ""}
                </Button>
              </div>
            </section>

            {/* Personal Cooking Journal & Tweak Notes */}
            <section className="rounded-2xl border bg-card p-6 shadow-card">
              <div className="mb-4 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <BookOpen className="size-4 text-primary" />
                  <h2 className="text-xl font-semibold">Cooking Journal</h2>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant={isCooked ? "default" : "outline"}
                  disabled={journalSaving}
                  onClick={() => {
                    const nextCooked = !isCooked;
                    void updateJournal({ cooked: nextCooked });
                    toast.success(nextCooked ? "Marked as Cooked!" : "Removed Cooked status");
                  }}
                  className={cn(
                    "rounded-full text-xs",
                    isCooked && "bg-accent text-accent-foreground hover:bg-accent/90",
                  )}
                >
                  <Check className="size-3.5" />
                  {isCooked ? "Cooked It!" : "Mark Cooked"}
                </Button>
              </div>

              <div className="mb-4 flex items-center justify-between gap-2 border-b pb-3">
                <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Personal Rating
                </span>
                <div className="flex items-center gap-1" role="group" aria-label="Recipe rating">
                  {[1, 2, 3, 4, 5].map((star) => {
                    const filled = currentRating != null && star <= currentRating;
                    return (
                      <button
                        key={star}
                        type="button"
                        onClick={() => {
                          const nextRating = currentRating === star ? null : star;
                          void updateJournal({ rating: nextRating, cooked: true });
                        }}
                        className="rounded p-1 transition hover:scale-110"
                        aria-label={`Rate ${star} out of 5 stars`}
                      >
                        <Star
                          className={cn(
                            "size-5 transition",
                            filled
                              ? "fill-primary text-primary"
                              : "text-muted-foreground/40 hover:text-primary/70",
                          )}
                        />
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <label
                  htmlFor="kitchen-notes"
                  className="text-xs font-medium uppercase tracking-wider text-muted-foreground"
                >
                  My Kitchen Notes
                </label>
                <Textarea
                  id="kitchen-notes"
                  rows={3}
                  value={notesDraft}
                  onChange={(e) => setNotesDraft(e.target.value)}
                  placeholder='e.g. "Added extra chili flakes and toasted sesame oil, 10/10"'
                />
                <div className="flex justify-end">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={journalSaving}
                    onClick={() => {
                      void updateJournal({ notes: notesDraft }).then(() => {
                        toast.success("Kitchen notes saved");
                      });
                    }}
                    className="rounded-full text-xs"
                  >
                    {journalSaving ? "Saving…" : "Save Notes"}
                  </Button>
                </div>
              </div>
            </section>
          </div>

          <section>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-2xl font-semibold">Steps</h2>
                <p className="text-xs text-muted-foreground">
                  Tap any highlighted time duration to start a countdown timer
                </p>
              </div>
              <label className="flex cursor-pointer items-center gap-2 rounded-full border bg-card px-3 py-1.5 text-sm font-medium whitespace-nowrap">
                <ChefHat className="size-4 text-primary" /> Hands-Free Mode
                <Switch checked={cooking} onCheckedChange={setCooking} />
              </label>
            </div>
            {steps.length ? (
              <ol className="space-y-4">
                {steps.map((s, idx) => {
                  const segments = parseStepWithInlineMeasurements(
                    s,
                    data.recipe_ingredients,
                    scale,
                  );
                  return (
                    <li key={idx} className="flex gap-4 rounded-2xl border bg-card p-4">
                      <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary font-display text-sm font-semibold text-primary-foreground tabular-nums">
                        {idx + 1}
                      </span>
                      <p className="pt-1 text-base leading-relaxed">
                        {segments.map((seg, segIdx) =>
                          seg.type === "time" && seg.seconds ? (
                            <button
                              key={segIdx}
                              type="button"
                              onClick={() => startStepTimer(idx, seg.text, seg.seconds!)}
                              className="mx-0.5 inline-flex items-center gap-1 rounded-md border border-primary/35 bg-terracotta-soft/75 px-1.5 py-0.5 font-medium text-primary transition hover:bg-primary hover:text-primary-foreground"
                              title={`Start countdown timer for ${seg.text}`}
                            >
                              <Timer className="size-3.5 shrink-0" />
                              <span>{seg.text}</span>
                            </button>
                          ) : seg.type === "measurement" ? (
                            <span
                              key={segIdx}
                              className="mx-0.5 inline-block rounded bg-terracotta-soft/70 px-1.5 py-0.5 font-bold text-primary"
                            >
                              {seg.text}
                              {seg.amountHint && (
                                <span className="ml-1 font-semibold text-foreground/80">
                                  ({seg.amountHint})
                                </span>
                              )}
                            </span>
                          ) : (
                            <span key={segIdx}>{seg.text}</span>
                          ),
                        )}
                      </p>
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p className="text-sm text-muted-foreground">
                Steps will appear once this video is synced.
              </p>
            )}
          </section>
        </div>
      </main>

      <CookingTimersBar timers={timers} setTimers={setTimers} />
    </div>
  );
}
