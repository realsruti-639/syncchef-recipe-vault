import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useSuspenseQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  CalendarDays,
  Clock,
  FolderOpen,
  LayoutGrid,
  Loader2,
  LogOut,
  Plus,
  Refrigerator,
  Sparkles,
  Utensils,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  matchesQuery,
  mergeExtractedRecipe,
  recipesQuery,
  saveExtractedRecipe,
  type Recipe,
} from "@/lib/recipes";
import { getResolvedRecipeMeta, META_CHANGE_EVENT } from "@/lib/companion-meta";
import { extractSharedRecipeInput, normalizeSocialUrl } from "@/lib/import-parsers";
import {
  buildAutoCollections,
  findDuplicateRecipe,
  FRIDGE_STAPLES,
  matchesQuickMood,
  needsRecipeReview,
  QUICK_MOODS,
  scoreRecipesByPantry,
  type AutoCollectionFolder,
  type PantryMatchResult,
  type QuickMoodId,
} from "@/lib/power-features";
import { extractRecipeFn, searchVaultAiFn } from "@/lib/sync-server-fns";
import { Logo } from "@/components/Logo";
import { RecipeCard } from "@/components/RecipeCard";
import { ImportDialog } from "@/components/ImportDialog";
import { PWAInstallButton } from "@/components/PWAInstallButton";
import { ShoppingListDrawer } from "@/components/ShoppingListDrawer";
import { PickForMeDialog } from "@/components/PickForMeDialog";
import { MealPlannerView } from "@/components/MealPlannerView";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type VaultSearch = {
  share_url?: string | undefined;
  share_text?: string | undefined;
  share_title?: string | undefined;
};

export const Route = createFileRoute("/_authenticated/vault")({
  validateSearch: (search: Record<string, unknown>): VaultSearch => ({
    share_url: typeof search["share_url"] === "string" ? search["share_url"] : undefined,
    share_text: typeof search["share_text"] === "string" ? search["share_text"] : undefined,
    share_title: typeof search["share_title"] === "string" ? search["share_title"] : undefined,
  }),
  head: () => ({
    meta: [
      { title: "Your Vault — SyncChef" },
      {
        name: "description",
        content: "All your saved recipe videos from Instagram, YouTube and Pinterest in one place.",
      },
      { property: "og:title", content: "Your Vault — SyncChef" },
      { property: "og:description", content: "All your saved recipe videos in one place." },
    ],
  }),
  loader: ({ context }) => context.queryClient.ensureQueryData(recipesQuery),
  component: Vault,
});

const FILTERS = [
  { id: "all", label: "All" },
  { id: "instagram", label: "Instagram" },
  { id: "youtube", label: "YouTube" },
  { id: "pinterest", label: "Pinterest" },
  { id: "cooked", label: "Cooked Before" },
  { id: "needs_review", label: "Needs Review / Uncategorized" },
];

type VaultViewMode = "recipes" | "collections" | "fridge" | "mealplan";

interface AiSearchState {
  query: string;
  matchingIds: Set<string>;
  summary: string;
}

function Vault() {
  const { data } = useSuspenseQuery(recipesQuery);
  const searchParams = Route.useSearch();
  const [filter, setFilter] = useState("all");
  const [activeMood, setActiveMood] = useState<QuickMoodId | null>(null);
  const [viewMode, setViewMode] = useState<VaultViewMode>("recipes");
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiSearch, setAiSearch] = useState<AiSearchState | null>(null);
  const [shareSyncing, setShareSyncing] = useState<string | null>(null);
  const [metaVersion, setMetaVersion] = useState(0);
  const handledShareRef = useRef<string | null>(null);

  // Fridge Matcher state
  const [pantryItems, setPantryItems] = useState<string[]>([]);
  const [pantryDraft, setPantryDraft] = useState("");

  const qc = useQueryClient();
  const navigate = useNavigate();

  // Recompute Cooked Before filter cleanly whenever journal metadata updates
  useEffect(() => {
    const onMetaChange = () => setMetaVersion((v) => v + 1);
    window.addEventListener(META_CHANGE_EVENT, onMetaChange);
    return () => window.removeEventListener(META_CHANGE_EVENT, onMetaChange);
  }, []);

  // Handle Android 1-Tap Web Share Target (/vault?share_url=...&share_text=...)
  useEffect(() => {
    const rawUrl = searchParams.share_url;
    const rawText = searchParams.share_text;
    const rawTitle = searchParams.share_title;
    if (!rawUrl && !rawText) return;

    const fingerprint = `${rawUrl ?? ""}|${rawText ?? ""}|${rawTitle ?? ""}`;
    if (handledShareRef.current === fingerprint) return;
    handledShareRef.current = fingerprint;

    const shared = extractSharedRecipeInput({
      share_url: rawUrl,
      share_text: rawText,
      share_title: rawTitle,
    });

    const clearShareParams = () => {
      void navigate({ to: "/vault", search: {}, replace: true });
    };

    if (!shared) {
      toast.error("No Instagram, YouTube, or Pinterest recipe link found in shared content.");
      clearShareParams();
      return;
    }

    const alreadySaved = data.some(
      (r) => normalizeSocialUrl(r.source_url) === shared.normalizedUrl,
    );
    if (alreadySaved) {
      toast.info("This recipe is already in your vault!");
      clearShareParams();
      return;
    }

    setShareSyncing(shared.url);
    void (async () => {
      try {
        const res = await extractRecipeFn({
          data: {
            url: shared.url,
            ...(shared.notes ? { notes: shared.notes } : {}),
            ...(shared.hintTitle ? { hintTitle: shared.hintTitle } : {}),
          },
        });
        if (!res.ok) {
          toast.error(res.error);
          return;
        }
        const duplicate = findDuplicateRecipe(data, {
          url: res.recipe.source_url,
          title: res.recipe.title,
        });
        if (duplicate) {
          await mergeExtractedRecipe(duplicate.recipe, res.recipe);
          await qc.invalidateQueries({ queryKey: ["recipes"] });
          toast.success(`Merged shared recipe into "${duplicate.recipe.title}"`);
          return;
        }
        await saveExtractedRecipe(res.recipe);
        await qc.invalidateQueries({ queryKey: ["recipes"] });
        toast.success("Recipe synced from Share menu!");
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Could not sync shared recipe.";
        toast.error(msg);
      } finally {
        setShareSyncing(null);
        clearShareParams();
      }
    })();
  }, [
    searchParams.share_url,
    searchParams.share_text,
    searchParams.share_title,
    data,
    navigate,
    qc,
  ]);

  const activeAiResult = aiSearch && aiSearch.query === q.trim() ? aiSearch : null;

  const { cookedCount, needsReviewCount } = useMemo(() => {
    void metaVersion;
    let cooked = 0;
    let review = 0;
    for (const r of data) {
      if (getResolvedRecipeMeta(r).journal?.cooked) cooked++;
      if (needsRecipeReview(r)) review++;
    }
    return { cookedCount: cooked, needsReviewCount: review };
  }, [data, metaVersion]);

  const baseFiltered = useMemo(() => {
    void metaVersion;
    const byCategory = data.filter((r) => {
      if (filter === "cooked") {
        if (!getResolvedRecipeMeta(r).journal?.cooked) return false;
      } else if (filter === "needs_review") {
        if (!needsRecipeReview(r)) return false;
      } else if (filter !== "all") {
        if (r.platform !== filter) return false;
      }

      if (activeMood) {
        return matchesQuickMood(r, activeMood, getResolvedRecipeMeta(r));
      }
      return true;
    });
    if (activeAiResult) {
      return byCategory.filter((r) => activeAiResult.matchingIds.has(r.id));
    }
    return byCategory.filter((r) => matchesQuery(r, q));
  }, [data, filter, activeMood, q, activeAiResult, metaVersion]);

  const pantryMatches = useMemo(() => {
    if (viewMode !== "fridge" || pantryItems.length === 0) return null;
    const results = scoreRecipesByPantry(baseFiltered, pantryItems);
    const map = new Map<string, PantryMatchResult>();
    for (const item of results) {
      map.set(item.recipe.id, item);
    }
    return { ordered: results, byId: map };
  }, [baseFiltered, pantryItems, viewMode]);

  const displayList: Recipe[] = useMemo(() => {
    if (pantryMatches) return pantryMatches.ordered.map((m) => m.recipe);
    return baseFiltered;
  }, [baseFiltered, pantryMatches]);

  const collections = useMemo(() => buildAutoCollections(data), [data]);
  const selectedFolder: AutoCollectionFolder | null = useMemo(
    () => collections.find((c) => c.id === selectedFolderId) ?? null,
    [collections, selectedFolderId],
  );

  const groupedCollections = useMemo(() => {
    return {
      speed: collections.filter((c) => c.group === "speed"),
      cuisine: collections.filter((c) => c.group === "cuisine"),
      ingredient: collections.filter((c) => c.group === "ingredient"),
    };
  }, [collections]);

  async function handleAskVaultSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = q.trim();
    if (!trimmed) {
      setAiSearch(null);
      return;
    }

    if (viewMode === "collections" || viewMode === "mealplan") {
      setViewMode("recipes");
    }

    setAiBusy(true);
    try {
      const summaries = data.map((r) => ({
        id: r.id,
        title: r.title,
        platform: r.platform,
        cuisine: r.cuisine,
        meal_type: r.meal_type,
        prep_time_minutes: r.prep_time_minutes,
        difficulty: r.difficulty,
        equipment: r.equipment,
        dietary_tags: r.dietary_tags,
        flavor_profile: r.flavor_profile,
        ingredients: r.recipe_ingredients.map((i) => i.canonical_name),
      }));

      const result = await searchVaultAiFn({
        data: { query: trimmed, recipes: summaries },
      });

      setAiSearch({
        query: trimmed,
        matchingIds: new Set(result.matchingIds),
        summary: result.summary,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "AI search failed. Please try again.";
      toast.error(msg);
    } finally {
      setAiBusy(false);
    }
  }

  function clearSearch() {
    setQ("");
    setAiSearch(null);
  }

  function togglePantryItem(item: string) {
    const lower = item.trim().toLowerCase();
    setPantryItems((prev) => {
      const exists = prev.some((p) => p.toLowerCase() === lower);
      if (exists) return prev.filter((p) => p.toLowerCase() !== lower);
      return [...prev, item.trim()];
    });
  }

  function handleAddCustomPantry(e: React.FormEvent) {
    e.preventDefault();
    const parts = pantryDraft
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    setPantryItems((prev) => {
      const existing = new Set(prev.map((p) => p.toLowerCase()));
      const merged = [...prev];
      for (const p of parts) {
        if (!existing.has(p.toLowerCase())) {
          existing.add(p.toLowerCase());
          merged.push(p);
        }
      }
      return merged;
    });
    setPantryDraft("");
  }

  async function signOut() {
    await qc.cancelQueries();
    qc.clear();
    await supabase.auth.signOut();
    navigate({ to: "/auth", replace: true });
  }

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 border-b bg-background/90 backdrop-blur">
        <div className="mx-auto max-w-7xl space-y-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2 sm:gap-3">
            <Logo />
            <form onSubmit={handleAskVaultSubmit} className="relative flex flex-1 items-center">
              <Sparkles className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-primary" />
              <input
                value={q}
                onChange={(e) => {
                  const val = e.target.value;
                  setQ(val);
                  if (!val.trim()) setAiSearch(null);
                }}
                placeholder="Ask your vault… “Japanese chicken and zucchini” or “spicy noodles under 20 min”"
                className="h-11 w-full rounded-full border bg-card pl-11 pr-28 text-sm shadow-card outline-none transition focus:border-primary focus:ring-2 focus:ring-ring/30"
              />
              <div className="absolute right-1.5 flex items-center gap-1">
                {q && (
                  <button
                    type="button"
                    onClick={clearSearch}
                    className="grid size-7 place-items-center rounded-full text-muted-foreground transition hover:bg-muted hover:text-foreground"
                    aria-label="Clear search"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
                <Button
                  type="submit"
                  size="sm"
                  disabled={aiBusy || !q.trim()}
                  className="h-8 rounded-full px-3 text-xs whitespace-nowrap"
                >
                  {aiBusy ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin" />
                      <span className="hidden sm:inline">Asking…</span>
                    </>
                  ) : (
                    "Ask AI"
                  )}
                </Button>
              </div>
            </form>
            <ShoppingListDrawer />
            <PWAInstallButton />
            <ImportDialog />
            <Button variant="ghost" size="icon" onClick={signOut} aria-label="Sign out">
              <LogOut />
            </Button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
            <div className="flex items-center gap-1 overflow-x-auto rounded-full border bg-card p-1">
              <button
                type="button"
                onClick={() => {
                  setViewMode("recipes");
                  setSelectedFolderId(null);
                }}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 text-xs font-semibold transition whitespace-nowrap",
                  viewMode === "recipes"
                    ? "bg-foreground text-background"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <LayoutGrid className="size-3.5" />
                Recipes
              </button>
              <button
                type="button"
                onClick={() => setViewMode("collections")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 text-xs font-semibold transition whitespace-nowrap",
                  viewMode === "collections"
                    ? "bg-foreground text-background"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <FolderOpen className="size-3.5" />
                Collections
              </button>
              <button
                type="button"
                onClick={() => {
                  setViewMode(viewMode === "fridge" ? "recipes" : "fridge");
                  setSelectedFolderId(null);
                }}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 text-xs font-semibold transition whitespace-nowrap",
                  viewMode === "fridge"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Refrigerator className="size-3.5" />
                Fridge Match
                {pantryItems.length > 0 && (
                  <span className="ml-0.5 tabular-nums">({pantryItems.length})</span>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  setViewMode("mealplan");
                  setSelectedFolderId(null);
                }}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 text-xs font-semibold transition whitespace-nowrap",
                  viewMode === "mealplan"
                    ? "bg-foreground text-background"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <CalendarDays className="size-3.5" />
                Meal Plan
              </button>
            </div>

            <div className="flex items-center gap-2 overflow-x-auto">
              {(viewMode === "recipes" || viewMode === "fridge") &&
                FILTERS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setFilter(f.id)}
                    className={cn(
                      "shrink-0 rounded-full border px-3.5 py-1 text-xs font-medium transition whitespace-nowrap",
                      filter === f.id
                        ? "border-foreground bg-foreground text-background"
                        : "bg-card text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {f.label}
                    {f.id === "needs_review" && needsReviewCount > 0 && (
                      <span className="ml-1.5 tabular-nums opacity-80">({needsReviewCount})</span>
                    )}
                  </button>
                ))}
              <PickForMeDialog recipes={data} />
            </div>
          </div>

          {/* Quick Mood Bar + Live Vault Counter */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {QUICK_MOODS.map((mood) => {
                const isActive = activeMood === mood.id;
                return (
                  <button
                    key={mood.id}
                    type="button"
                    onClick={() => {
                      const next = isActive ? null : mood.id;
                      setActiveMood(next);
                      if (next && (viewMode === "collections" || viewMode === "mealplan")) {
                        setViewMode("recipes");
                        setSelectedFolderId(null);
                      }
                    }}
                    className={cn(
                      "shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition whitespace-nowrap",
                      isActive
                        ? "border-primary bg-primary text-primary-foreground shadow-sm"
                        : "border-border bg-secondary/50 text-foreground hover:border-primary/40 hover:bg-terracotta-soft/55",
                    )}
                  >
                    {mood.label}
                  </button>
                );
              })}
              {activeMood && (
                <button
                  type="button"
                  onClick={() => setActiveMood(null)}
                  className="shrink-0 rounded-full px-2.5 py-1 text-xs font-medium text-muted-foreground transition hover:text-foreground whitespace-nowrap"
                >
                  Clear mood
                </button>
              )}
            </div>

            <div className="shrink-0 rounded-full border bg-card px-3 py-1 text-xs font-semibold text-foreground tabular-nums whitespace-nowrap">
              {data.length} {data.length === 1 ? "Recipe" : "Recipes"} · {cookedCount} Cooked
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
        {shareSyncing && (
          <div className="mb-6 flex items-center gap-3 rounded-2xl border bg-terracotta-soft/60 px-4 py-3 text-sm text-foreground shadow-card">
            <Loader2 className="size-4 shrink-0 animate-spin text-primary" />
            <span className="truncate">
              Syncing shared recipe in the background: <strong>{shareSyncing}</strong>
            </span>
          </div>
        )}

        {activeAiResult && viewMode !== "collections" && viewMode !== "mealplan" && (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border bg-sage-soft/65 px-4 py-3 shadow-card">
            <div className="flex items-start gap-2.5 text-sm">
              <Sparkles className="mt-0.5 size-4 shrink-0 text-accent" />
              <p className="text-foreground">{activeAiResult.summary}</p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={clearSearch}
              className="shrink-0 rounded-full bg-card"
            >
              <X className="size-3.5" />
              Clear Search
            </Button>
          </div>
        )}

        {/* 1. FRIDGE MATCH PANEL */}
        {viewMode === "fridge" && (
          <section className="mb-8 rounded-2xl border bg-card p-5 shadow-card">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-xl font-semibold">What&apos;s in My Fridge?</h2>
                <p className="mt-0.5 text-sm text-muted-foreground">
                  Tap staples or add ingredients on hand to rank every recipe by pantry match.
                </p>
              </div>
              {pantryItems.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setPantryItems([])}
                  className="rounded-full text-xs"
                >
                  Clear ingredients
                </Button>
              )}
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              {FRIDGE_STAPLES.map((staple) => {
                const active = pantryItems.some((p) => p.toLowerCase() === staple.toLowerCase());
                return (
                  <button
                    key={staple}
                    type="button"
                    onClick={() => togglePantryItem(staple)}
                    className={cn(
                      "rounded-full border px-3.5 py-1.5 text-xs font-medium transition whitespace-nowrap",
                      active
                        ? "border-primary bg-primary text-primary-foreground"
                        : "bg-secondary/50 text-foreground hover:border-primary/50 hover:bg-terracotta-soft/50",
                    )}
                  >
                    {active ? `✓ ${staple}` : `+ ${staple}`}
                  </button>
                );
              })}
            </div>

            <form onSubmit={handleAddCustomPantry} className="mt-4 flex gap-2 sm:max-w-md">
              <Input
                value={pantryDraft}
                onChange={(e) => setPantryDraft(e.target.value)}
                placeholder="Add more (e.g. zucchini, ginger, coconut milk)…"
                className="h-9 text-sm"
              />
              <Button type="submit" size="sm" variant="secondary" className="shrink-0 rounded-full">
                <Plus className="size-3.5" /> Add
              </Button>
            </form>

            {pantryItems.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">On hand:</span>
                {pantryItems.map((item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() => togglePantryItem(item)}
                    className="inline-flex items-center gap-1 rounded-full bg-sage-soft px-2.5 py-0.5 font-medium text-accent transition hover:bg-destructive/15 hover:text-destructive"
                    title={`Remove ${item}`}
                  >
                    <span>{item}</span>
                    <X className="size-3" />
                  </button>
                ))}
              </div>
            )}
          </section>
        )}

        {/* VIEW MODES */}
        {viewMode === "mealplan" ? (
          <MealPlannerView recipes={data} />
        ) : viewMode === "collections" ? (
          selectedFolder ? (
            <div>
              <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <button
                    type="button"
                    onClick={() => setSelectedFolderId(null)}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
                  >
                    <ArrowLeft className="size-3.5" /> Back to All Collections
                  </button>
                  <h1 className="text-3xl font-semibold sm:text-4xl">{selectedFolder.title}</h1>
                </div>
                <span className="text-sm text-muted-foreground tabular-nums">
                  {selectedFolder.recipes.length}{" "}
                  {selectedFolder.recipes.length === 1 ? "recipe" : "recipes"}
                </span>
              </div>
              <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {selectedFolder.recipes.map((r) => (
                  <RecipeCard key={r.id} recipe={r} />
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-10">
              <div className="flex items-end justify-between">
                <div>
                  <h1 className="text-3xl font-semibold sm:text-4xl">Smart Collections</h1>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Automatically grouped by prep speed, cuisine, and main ingredient.
                  </p>
                </div>
                <span className="text-sm text-muted-foreground tabular-nums">
                  {collections.length} folders
                </span>
              </div>

              {(
                [
                  {
                    key: "speed",
                    heading: "Quick & Express",
                    icon: Clock,
                    items: groupedCollections.speed,
                  },
                  {
                    key: "cuisine",
                    heading: "By Cuisine",
                    icon: Utensils,
                    items: groupedCollections.cuisine,
                  },
                  {
                    key: "ingredient",
                    heading: "By Main Protein & Base",
                    icon: FolderOpen,
                    items: groupedCollections.ingredient,
                  },
                ] as const
              ).map(
                (section) =>
                  section.items.length > 0 && (
                    <section key={section.key} className="space-y-4">
                      <div className="flex items-center gap-2 border-b pb-2">
                        <section.icon className="size-4 text-primary" />
                        <h2 className="text-xl font-semibold">{section.heading}</h2>
                      </div>
                      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                        {section.items.map((folder) => {
                          const thumbs = folder.recipes.slice(0, 3);
                          return (
                            <button
                              key={folder.id}
                              type="button"
                              onClick={() => setSelectedFolderId(folder.id)}
                              className="group flex flex-col overflow-hidden rounded-2xl border bg-card text-left shadow-card transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lift"
                            >
                              <div className="grid h-28 w-full grid-cols-3 gap-0.5 bg-muted">
                                {[0, 1, 2].map((slot) => {
                                  const rec = thumbs[slot];
                                  return rec?.thumbnail_url ? (
                                    <img
                                      key={rec.id}
                                      src={rec.thumbnail_url}
                                      alt={rec.title}
                                      referrerPolicy="no-referrer"
                                      className="size-full object-cover"
                                    />
                                  ) : (
                                    <div
                                      key={slot}
                                      className="grid size-full place-items-center bg-secondary/60 text-xs text-muted-foreground"
                                    >
                                      {rec ? rec.title.slice(0, 1).toUpperCase() : ""}
                                    </div>
                                  );
                                })}
                              </div>
                              <div className="flex items-center justify-between gap-2 p-4">
                                <div className="min-w-0">
                                  <div className="text-xs font-medium uppercase tracking-wider text-accent">
                                    {folder.groupLabel}
                                  </div>
                                  <div className="truncate text-lg font-semibold group-hover:text-primary">
                                    {folder.title}
                                  </div>
                                </div>
                                <span className="shrink-0 rounded-full bg-secondary px-2.5 py-1 text-xs font-semibold text-foreground tabular-nums">
                                  {folder.recipes.length}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </section>
                  ),
              )}
            </div>
          )
        ) : (
          <>
            <div className="mb-6 flex items-end justify-between">
              <h1 className="text-3xl font-semibold sm:text-4xl">
                {viewMode === "fridge"
                  ? pantryItems.length > 0
                    ? "Ranked by what you have"
                    : "Fridge matcher"
                  : activeMood
                    ? (QUICK_MOODS.find((m) => m.id === activeMood)?.label ?? "Mood filter")
                    : filter === "needs_review"
                      ? "Needs review & uncategorized"
                      : filter === "cooked"
                        ? "Cooked before"
                        : q
                          ? "Results from your vault"
                          : "Your recipe vault"}
              </h1>
              <span className="text-sm text-muted-foreground tabular-nums">
                {displayList.length} {displayList.length === 1 ? "recipe" : "recipes"}
              </span>
            </div>
            {displayList.length ? (
              <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {displayList.map((r) => (
                  <RecipeCard key={r.id} recipe={r} pantryMatch={pantryMatches?.byId.get(r.id)} />
                ))}
              </div>
            ) : (
              <div className="rounded-2xl border border-dashed bg-card p-12 text-center text-muted-foreground">
                <p>
                  {filter === "needs_review"
                    ? "All synced recipes look clean and categorized!"
                    : activeMood === "must_try"
                      ? "No recipes in your Must-Try Queue yet. Tap the flame icon on any recipe card to queue it!"
                      : filter === "cooked"
                        ? "No recipes marked as Cooked yet. Open any recipe and click Mark Cooked!"
                        : "Nothing matches yet. Try another search or import a new video."}
                </p>
                {(q || activeMood || filter !== "all") && (
                  <div className="mt-4 flex flex-wrap justify-center gap-2">
                    {q && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={clearSearch}
                        className="rounded-full"
                      >
                        Clear Search
                      </Button>
                    )}
                    {(activeMood || filter !== "all") && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setActiveMood(null);
                          setFilter("all");
                        }}
                        className="rounded-full"
                      >
                        Show All Recipes
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
