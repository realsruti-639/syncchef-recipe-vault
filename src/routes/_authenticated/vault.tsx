import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useSuspenseQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  BookMarked,
  CalendarDays,
  Check,
  Clock,
  FolderOpen,
  History,
  LayoutGrid,
  Loader2,
  LogOut,
  Pencil,
  Plus,
  Printer,
  Refrigerator,
  RotateCcw,
  Sparkles,
  Tags,
  Trash2,
  UserRound,
  Users,
  Utensils,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  buildOfflinePendingRecipePlaceholder,
  enqueueOfflineAction,
  isBrowserOnline,
  isNetworkError,
  upsertRecipeOfflineCache,
} from "@/lib/offline-store";
import {
  deleteRecipesFromVault,
  matchesQuery,
  mergeExtractedRecipe,
  recipesQuery,
  saveExtractedRecipe,
  type Recipe,
} from "@/lib/recipes";
import {
  getRecipeCreatorName,
  getResolvedRecipeMeta,
  META_CHANGE_EVENT,
} from "@/lib/companion-meta";
import { COOKBOOK_PRESETS, useCustomCookbooks, type CustomCookbook } from "@/lib/cookbooks";
import { extractSharedRecipeInput, normalizeSocialUrl } from "@/lib/import-parsers";
import { usePermanentPantry } from "@/lib/pantry-staples";
import {
  buildAutoCollections,
  buildCreatorHub,
  buildVaultTagCloud,
  extractQuickLinkCollections,
  findDuplicateRecipe,
  FRIDGE_STAPLES,
  getQuickLinkCardDetails,
  getUniqueRecipesFromIds,
  isIncompleteOrFailedRecipe,
  isQuickLinkRecipe,
  matchesQuickMood,
  needsRecipeReview,
  QUICK_MOODS,
  recipeMatchesSelectedTags,
  scoreRecipesByPantry,
  type AutoCollectionFolder,
  type PantryMatchResult,
  type QuickMoodId,
} from "@/lib/power-features";
import { extractRecipeFn, searchVaultAiFn, decodeCravingAiFn } from "@/lib/sync-server-fns";
import { Logo } from "@/components/Logo";
import { OfflineStatusBadge } from "@/components/OfflineStatusBadge";
import { SettingsDialog } from "@/components/SettingsDialog";
import { RecipeCard } from "@/components/RecipeCard";
import { ImportDialog } from "@/components/ImportDialog";
import { PWAInstallButton } from "@/components/PWAInstallButton";
import { ShoppingListDrawer } from "@/components/ShoppingListDrawer";
import { PantryStaplesDialog } from "@/components/PantryStaplesDialog";
import { ThemeToggle } from "@/components/ThemeToggle";
import { PickForMeDialog } from "@/components/PickForMeDialog";
import { MashupLabDialog } from "@/components/MashupLabDialog";
import { CompareVersionsDialog } from "@/components/CompareVersionsDialog";
import { FeastPlannerDialog } from "@/components/FeastPlannerDialog";
import { FoodDnaDialog } from "@/components/FoodDnaDialog";
import {
  TakeoutCrusherDialog,
  type ActiveTakeoutBannerState,
} from "@/components/TakeoutCrusherDialog";
import { PrintableCookbookModal } from "@/components/PrintableCookbookModal";
import { MealPlannerView } from "@/components/MealPlannerView";
import { CookingHistoryView } from "@/components/CookingHistoryView";
import { useSyncQueue } from "@/contexts/SyncQueueContext";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type VaultSearch = {
  share_url?: string | undefined;
  share_text?: string | undefined;
  share_title?: string | undefined;
  creator?: string | undefined;
};

export const Route = createFileRoute("/_authenticated/vault")({
  validateSearch: (search: Record<string, unknown>): VaultSearch => ({
    share_url: typeof search["share_url"] === "string" ? search["share_url"] : undefined,
    share_text: typeof search["share_text"] === "string" ? search["share_text"] : undefined,
    share_title: typeof search["share_title"] === "string" ? search["share_title"] : undefined,
    creator: typeof search["creator"] === "string" ? search["creator"] : undefined,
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
  { id: "quick_links", label: "📌 Saved Links / Needs Caption" },
];

type VaultViewMode = "recipes" | "collections" | "creators" | "fridge" | "mealplan" | "history";

interface AiSearchState {
  query: string;
  mode: "search" | "craving";
  matchingIds: Set<string>;
  orderedIds: string[];
  cravingNotesById?: Map<string, string> | undefined;
  summary: string;
}

function Vault() {
  const { data } = useSuspenseQuery(recipesQuery);
  const { staples } = usePermanentPantry();
  const { queueActive, retryQuickLinkRecipes } = useSyncQueue();
  const {
    cookbooks,
    createCookbook,
    updateCookbookDetails,
    deleteCookbook,
    toggleRecipeInCookbook,
  } = useCustomCookbooks();
  const searchParams = Route.useSearch();
  const [filter, setFilter] = useState("all");
  const [selectedQuickLinkCollection, setSelectedQuickLinkCollection] = useState<string | null>(
    null,
  );
  const [selectedCreator, setSelectedCreator] = useState<string | null>(
    searchParams.creator ?? null,
  );
  const [activeMood, setActiveMood] = useState<QuickMoodId | null>(null);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [tagsExpanded, setTagsExpanded] = useState(false);
  const [viewMode, setViewMode] = useState<VaultViewMode>("recipes");
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [selectedCookbookId, setSelectedCookbookId] = useState<string | null>(null);
  const [showNewBookForm, setShowNewBookForm] = useState(false);
  const [newBookName, setNewBookName] = useState("");
  const [newBookDesc, setNewBookDesc] = useState("");
  const [renamingBookId, setRenamingBookId] = useState<string | null>(null);
  const [renameBookDraft, setRenameBookDraft] = useState("");
  const [showBookRecipePicker, setShowBookRecipePicker] = useState(false);
  const [bookPickerQuery, setBookPickerQuery] = useState("");
  const [printableConfig, setPrintableConfig] = useState<{
    title: string;
    subtitle?: string | undefined;
    recipes: Recipe[];
  } | null>(null);
  const [q, setQ] = useState("");
  const [cravingMode, setCravingMode] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiSearch, setAiSearch] = useState<AiSearchState | null>(null);
  const [takeoutState, setTakeoutState] = useState<ActiveTakeoutBannerState | null>(null);
  const [shareSyncing, setShareSyncing] = useState<string | null>(null);
  const [metaVersion, setMetaVersion] = useState(0);
  const [clearScope, setClearScope] = useState<"both" | "quick_links" | "needs_review" | null>(
    null,
  );
  const [clearingBulk, setClearingBulk] = useState(false);
  const handledShareRef = useRef<string | null>(null);

  // Fridge Matcher state
  const [pantryItems, setPantryItems] = useState<string[]>([]);
  const [urgentItems, setUrgentItems] = useState<string[]>([]);
  const [pantryDraft, setPantryDraft] = useState("");
  const [urgentDraft, setUrgentDraft] = useState("");

  const qc = useQueryClient();
  const navigate = useNavigate();

  useEffect(() => {
    if (searchParams.creator) {
      setSelectedCreator(searchParams.creator);
      setViewMode("recipes");
    }
  }, [searchParams.creator]);

  // Recompute Cooked Before / Creator Hub cleanly whenever companion metadata updates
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

    const queueSharedOffline = async () => {
      const tempId = `offline-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const placeholder = buildOfflinePendingRecipePlaceholder({
        tempId,
        url: shared.url,
        platform: shared.platform,
        ...(shared.hintTitle ? { hintTitle: shared.hintTitle } : {}),
        ...(shared.notes ? { notes: shared.notes } : {}),
      });
      await enqueueOfflineAction({
        id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toISOString(),
        type: "extract_and_save_url",
        tempId,
        url: shared.url,
        ...(shared.hintTitle ? { hintTitle: shared.hintTitle } : {}),
        ...(shared.notes ? { notes: shared.notes } : {}),
      });
      await upsertRecipeOfflineCache(placeholder);
      qc.setQueryData<Recipe[]>(["recipes"], (prev = []) => [placeholder, ...prev]);
      toast.success("Offline Mode: Shared link queued — will extract automatically when online!");
    };

    setShareSyncing(shared.url);
    void (async () => {
      try {
        if (!isBrowserOnline()) {
          await queueSharedOffline();
          return;
        }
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
        if (isNetworkError(err)) {
          await queueSharedOffline();
          return;
        }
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

  const { completeRecipes, quickLinkRecipes } = useMemo(() => {
    const complete: Recipe[] = [];
    const quick: Recipe[] = [];
    for (const r of data) {
      if (isQuickLinkRecipe(r)) {
        quick.push(r);
      } else {
        complete.push(r);
      }
    }
    return { completeRecipes: complete, quickLinkRecipes: quick };
  }, [data]);

  const quickLinksCount = quickLinkRecipes.length;

  const quickLinkCollections = useMemo(
    () => extractQuickLinkCollections(quickLinkRecipes),
    [quickLinkRecipes],
  );

  const { cookedCount, needsReviewCount, needsReviewRecipes } = useMemo(() => {
    void metaVersion;
    let cooked = 0;
    const reviewList: Recipe[] = [];
    for (const r of completeRecipes) {
      if (getResolvedRecipeMeta(r).journal?.cooked) cooked++;
      if (needsRecipeReview(r)) reviewList.push(r);
    }
    return {
      cookedCount: cooked,
      needsReviewCount: reviewList.length,
      needsReviewRecipes: reviewList,
    };
  }, [completeRecipes, metaVersion]);

  const incompleteRecipes = useMemo(() => {
    void metaVersion;
    return data.filter(
      (r) => isIncompleteOrFailedRecipe(r) && (r.user_id !== null || r.id.startsWith("offline-")),
    );
  }, [data, metaVersion]);

  const creatorHub = useMemo(() => {
    void metaVersion;
    return buildCreatorHub(completeRecipes);
  }, [completeRecipes, metaVersion]);

  const tagCloud = useMemo(() => {
    void metaVersion;
    return buildVaultTagCloud(completeRecipes);
  }, [completeRecipes, metaVersion]);

  const baseFiltered = useMemo(() => {
    void metaVersion;
    if (filter === "quick_links") {
      const needle = q.trim().toLowerCase();
      return quickLinkRecipes.filter((r) => {
        const details = getQuickLinkCardDetails(r);
        if (
          selectedQuickLinkCollection &&
          details.collectionName?.toLowerCase() !== selectedQuickLinkCollection.toLowerCase()
        ) {
          return false;
        }
        if (selectedCreator) {
          const creator = getRecipeCreatorName(r);
          if (!creator || creator.toLowerCase() !== selectedCreator.toLowerCase()) {
            return false;
          }
        }
        if (!needle) return true;
        if (matchesQuery(r, q)) return true;
        const quickHay = [
          details.displayTitle,
          details.headerLabel,
          details.collectionName ?? "",
          details.shortcode ?? "",
          details.creatorName ?? "",
        ]
          .join(" ")
          .toLowerCase();
        return quickHay.includes(needle);
      });
    }

    const byCategory = completeRecipes.filter((r) => {
      const meta = getResolvedRecipeMeta(r);
      if (filter === "cooked") {
        if (!meta.journal?.cooked) return false;
      } else if (filter === "needs_review") {
        if (!needsRecipeReview(r)) return false;
      } else if (filter !== "all") {
        if (r.platform !== filter) return false;
      }

      if (selectedCreator) {
        const creator = getRecipeCreatorName(r);
        if (!creator || creator.toLowerCase() !== selectedCreator.toLowerCase()) {
          return false;
        }
      }

      if (activeMood && !matchesQuickMood(r, activeMood, meta)) {
        return false;
      }

      if (selectedTags.length > 0 && !recipeMatchesSelectedTags(r, selectedTags, meta)) {
        return false;
      }

      return true;
    });
    if (activeAiResult) {
      const filtered = byCategory.filter((r) => activeAiResult.matchingIds.has(r.id));
      if (activeAiResult.orderedIds.length > 0) {
        const orderIndex = new Map(activeAiResult.orderedIds.map((id, idx) => [id, idx]));
        return [...filtered].sort(
          (a, b) => (orderIndex.get(a.id) ?? 9999) - (orderIndex.get(b.id) ?? 9999),
        );
      }
      return filtered;
    }
    if (takeoutState) {
      const filtered = byCategory.filter((r) => takeoutState.matchingIds.has(r.id));
      const orderIndex = new Map(takeoutState.orderedIds.map((id, idx) => [id, idx]));
      return [...filtered]
        .filter((r) => matchesQuery(r, q))
        .sort((a, b) => (orderIndex.get(a.id) ?? 9999) - (orderIndex.get(b.id) ?? 9999));
    }
    return byCategory.filter((r) => matchesQuery(r, q));
  }, [
    completeRecipes,
    quickLinkRecipes,
    filter,
    selectedQuickLinkCollection,
    selectedCreator,
    activeMood,
    selectedTags,
    q,
    activeAiResult,
    takeoutState,
    metaVersion,
  ]);

  const pantryMatches = useMemo(() => {
    if (
      viewMode !== "fridge" ||
      (pantryItems.length === 0 && staples.length === 0 && urgentItems.length === 0)
    ) {
      return null;
    }
    const results = scoreRecipesByPantry(baseFiltered, pantryItems, staples, urgentItems);
    const map = new Map<string, PantryMatchResult>();
    for (const item of results) {
      map.set(item.recipe.id, item);
    }
    return { ordered: results, byId: map };
  }, [baseFiltered, pantryItems, staples, urgentItems, viewMode]);

  const displayList: Recipe[] = useMemo(() => {
    if (pantryMatches) return pantryMatches.ordered.map((m) => m.recipe);
    return baseFiltered;
  }, [baseFiltered, pantryMatches]);

  const collections = useMemo(() => buildAutoCollections(completeRecipes), [completeRecipes]);
  const selectedFolder: AutoCollectionFolder | null = useMemo(
    () => collections.find((c) => c.id === selectedFolderId) ?? null,
    [collections, selectedFolderId],
  );
  const selectedCookbook: CustomCookbook | null = useMemo(
    () => cookbooks.find((cb) => cb.id === selectedCookbookId) ?? null,
    [cookbooks, selectedCookbookId],
  );
  const selectedCookbookRecipes: Recipe[] = useMemo(
    () => (selectedCookbook ? getUniqueRecipesFromIds(data, selectedCookbook.recipeIds) : []),
    [selectedCookbook, data],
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

    if (
      viewMode === "collections" ||
      viewMode === "creators" ||
      viewMode === "mealplan" ||
      viewMode === "history"
    ) {
      setViewMode("recipes");
    }

    setAiBusy(true);
    setTakeoutState(null);
    try {
      const summaries = completeRecipes.map((r) => ({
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

      if (cravingMode) {
        const cravingResult = await decodeCravingAiFn({
          data: { query: trimmed, recipes: summaries },
        });
        const notesMap = new Map<string, string>();
        const orderedIds: string[] = [];
        for (const m of cravingResult.matches) {
          notesMap.set(m.id, m.cravingNote);
          orderedIds.push(m.id);
        }
        setAiSearch({
          query: trimmed,
          mode: "craving",
          matchingIds: new Set(orderedIds),
          orderedIds,
          cravingNotesById: notesMap,
          summary: cravingResult.summary,
        });
      } else {
        const result = await searchVaultAiFn({
          data: { query: trimmed, recipes: summaries },
        });

        setAiSearch({
          query: trimmed,
          mode: "search",
          matchingIds: new Set(result.matchingIds),
          orderedIds: result.matchingIds,
          summary: result.summary,
        });
      }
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
    setTakeoutState(null);
  }

  function togglePantryItem(item: string) {
    const lower = item.trim().toLowerCase();
    setPantryItems((prev) => {
      const exists = prev.some((p) => p.toLowerCase() === lower);
      if (exists) return prev.filter((p) => p.toLowerCase() !== lower);
      return [...prev, item.trim()];
    });
  }

  function toggleUrgentItem(item: string) {
    const trimmed = item.trim();
    if (!trimmed) return;
    const lower = trimmed.toLowerCase();
    setUrgentItems((prev) => {
      const exists = prev.some((p) => p.toLowerCase() === lower);
      if (exists) return prev.filter((p) => p.toLowerCase() !== lower);
      if (prev.length >= 3) {
        toast.info("Pick up to 3 Must Use Today perishables for the cleanest ranking.");
        return [...prev.slice(1), trimmed];
      }
      return [...prev, trimmed];
    });
  }

  function handleAddUrgentSubmit(e: React.FormEvent) {
    e.preventDefault();
    const parts = urgentDraft
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    for (const part of parts.slice(0, 3)) {
      const lower = part.toLowerCase();
      setUrgentItems((prev) =>
        prev.some((u) => u.toLowerCase() === lower) ? prev : [...prev.slice(-2), part],
      );
    }
    setUrgentDraft("");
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

  function openClearModal(preferred?: "both" | "quick_links" | "needs_review") {
    if (preferred) {
      setClearScope(preferred);
      return;
    }
    if (quickLinkRecipes.length > 0 && needsReviewRecipes.length > 0) {
      setClearScope("both");
    } else if (quickLinkRecipes.length > 0) {
      setClearScope("quick_links");
    } else if (needsReviewRecipes.length > 0) {
      setClearScope("needs_review");
    }
  }

  const clearTargetRecipes = useMemo(() => {
    if (!clearScope) return [] as Recipe[];
    if (clearScope === "quick_links") return quickLinkRecipes;
    if (clearScope === "needs_review") return needsReviewRecipes;
    const seen = new Set<string>();
    const combined: Recipe[] = [];
    for (const r of [...needsReviewRecipes, ...quickLinkRecipes]) {
      if (!seen.has(r.id)) {
        seen.add(r.id);
        combined.push(r);
      }
    }
    return combined;
  }, [clearScope, quickLinkRecipes, needsReviewRecipes]);

  async function handleConfirmBulkClear() {
    if (!clearScope || clearingBulk) return;
    const targetIds = clearTargetRecipes.map((r) => r.id);
    if (targetIds.length === 0) {
      setClearScope(null);
      return;
    }
    setClearingBulk(true);
    try {
      const { deletedIds, skippedReadOnlyCount } = await deleteRecipesFromVault(targetIds);
      const deletedSet = new Set(deletedIds);
      if (deletedSet.size > 0) {
        qc.setQueryData<Recipe[]>(["recipes"], (prev) =>
          (prev ?? []).filter((r) => !deletedSet.has(r.id)),
        );
        void qc.invalidateQueries({ queryKey: ["recipes"] });
        if (
          (filter === "quick_links" && quickLinkRecipes.every((r) => deletedSet.has(r.id))) ||
          (filter === "needs_review" && needsReviewRecipes.every((r) => deletedSet.has(r.id)))
        ) {
          setFilter("all");
          setSelectedQuickLinkCollection(null);
        }
        toast.success(
          `Cleared ${deletedSet.size} ${deletedSet.size === 1 ? "recipe" : "recipes"} from your vault.`,
        );
      } else if (skippedReadOnlyCount > 0) {
        toast.info("Sample starter recipes are read-only and cannot be deleted.");
      }
      if (deletedSet.size > 0 && skippedReadOnlyCount > 0) {
        toast.info(
          `Skipped ${skippedReadOnlyCount} read-only sample ${skippedReadOnlyCount === 1 ? "recipe" : "recipes"}.`,
        );
      }
      setClearScope(null);
    } catch (err) {
      console.error("[Vault] Failed to clear uncategorised / quick link recipes:", err);
      toast.error(err instanceof Error ? err.message : "Could not delete selected recipes.");
    } finally {
      setClearingBulk(false);
    }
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
                placeholder={
                  cravingMode
                    ? "Decode a craving… “crispy, spicy, tangy midnight snack” or “cozy rainy-evening comfort”"
                    : "Ask your vault… “Japanese chicken and zucchini” or “spicy noodles under 20 min”"
                }
                className="h-11 w-full rounded-full border bg-card pl-11 pr-52 text-sm shadow-card outline-none transition focus:border-primary focus:ring-2 focus:ring-ring/30 sm:pr-64"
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
                <button
                  type="button"
                  onClick={() => {
                    setCravingMode((prev) => !prev);
                    setAiSearch(null);
                  }}
                  aria-pressed={cravingMode}
                  title="Toggle sensory Craving Decoder mode"
                  className={cn(
                    "inline-flex h-8 shrink-0 items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition whitespace-nowrap",
                    cravingMode
                      ? "border-primary bg-terracotta-soft text-primary"
                      : "border-border bg-secondary/50 text-muted-foreground hover:border-primary/40 hover:text-foreground",
                  )}
                >
                  <span aria-hidden="true">✨</span>
                  <span className="hidden sm:inline">Decode Craving</span>
                  <span className="sm:hidden">Craving</span>
                </button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={aiBusy || !q.trim()}
                  className="h-8 shrink-0 rounded-full px-3 text-xs whitespace-nowrap"
                >
                  {aiBusy ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin" />
                      <span className="hidden sm:inline">
                        {cravingMode ? "Decoding…" : "Asking…"}
                      </span>
                    </>
                  ) : cravingMode ? (
                    "Decode"
                  ) : (
                    "Ask AI"
                  )}
                </Button>
              </div>
            </form>
            <OfflineStatusBadge className="hidden md:inline-flex" />
            <TakeoutCrusherDialog
              recipes={completeRecipes}
              onApplyToVault={(st) => {
                setTakeoutState(st);
                setAiSearch(null);
                setViewMode("recipes");
              }}
            />
            <PantryStaplesDialog compact />
            <ShoppingListDrawer />
            <PWAInstallButton />
            <ImportDialog />
            <SettingsDialog recipes={data} />
            <ThemeToggle />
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
                  setSelectedCookbookId(null);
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
                onClick={() => {
                  setViewMode("collections");
                  setSelectedFolderId(null);
                  setSelectedCookbookId(null);
                }}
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
                  setViewMode("creators");
                  setSelectedFolderId(null);
                  setSelectedCookbookId(null);
                }}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 text-xs font-semibold transition whitespace-nowrap",
                  viewMode === "creators"
                    ? "bg-foreground text-background"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Users className="size-3.5" />
                Creators
                {creatorHub.length > 0 && (
                  <span className="ml-0.5 tabular-nums opacity-80">({creatorHub.length})</span>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  setViewMode(viewMode === "fridge" ? "recipes" : "fridge");
                  setSelectedFolderId(null);
                  setSelectedCookbookId(null);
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
                  setSelectedCookbookId(null);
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
              <button
                type="button"
                onClick={() => {
                  setViewMode("history");
                  setSelectedFolderId(null);
                  setSelectedCookbookId(null);
                }}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 text-xs font-semibold transition whitespace-nowrap",
                  viewMode === "history"
                    ? "bg-foreground text-background"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <History className="size-3.5" />
                Cooking History
                {cookedCount > 0 && (
                  <span className="ml-0.5 tabular-nums opacity-80">({cookedCount})</span>
                )}
              </button>
            </div>

            <div className="flex items-center gap-2 overflow-x-auto">
              {(viewMode === "recipes" || viewMode === "fridge") &&
                FILTERS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => {
                      setFilter(f.id);
                      if (f.id !== "quick_links") {
                        setSelectedQuickLinkCollection(null);
                      } else if (viewMode === "fridge") {
                        setViewMode("recipes");
                      }
                    }}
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
                    {f.id === "quick_links" && (
                      <span className="ml-1.5 tabular-nums opacity-80">({quickLinksCount})</span>
                    )}
                  </button>
                ))}
              <PickForMeDialog recipes={completeRecipes} />
              <MashupLabDialog recipes={completeRecipes} />
              <CompareVersionsDialog recipes={completeRecipes} />
              <FeastPlannerDialog recipes={completeRecipes} />
              <FoodDnaDialog recipes={completeRecipes} />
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
                      if (
                        next &&
                        (viewMode === "collections" ||
                          viewMode === "creators" ||
                          viewMode === "mealplan" ||
                          viewMode === "history")
                      ) {
                        setViewMode("recipes");
                        setSelectedFolderId(null);
                        setSelectedCookbookId(null);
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

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <OfflineStatusBadge className="md:hidden" />
              {(viewMode === "recipes" || viewMode === "fridge") &&
                incompleteRecipes.length > 0 && (
                  <button
                    type="button"
                    disabled={queueActive || clearingBulk}
                    onClick={() =>
                      void retryQuickLinkRecipes(incompleteRecipes, {
                        label: "Retry All Incomplete",
                      })
                    }
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-primary/40 bg-primary/10 px-3 py-1 text-xs font-semibold text-primary shadow-sm transition hover:bg-primary hover:text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50 tabular-nums whitespace-nowrap"
                  >
                    <RotateCcw className="size-3" />
                    Retry All Incomplete ({incompleteRecipes.length})
                  </button>
                )}
              {(viewMode === "recipes" || viewMode === "fridge") &&
                (needsReviewCount > 0 || quickLinksCount > 0) && (
                  <button
                    type="button"
                    onClick={() => openClearModal()}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-destructive/30 bg-destructive/5 px-3 py-1 text-xs font-medium text-destructive transition hover:bg-destructive hover:text-destructive-foreground tabular-nums whitespace-nowrap"
                  >
                    <Trash2 className="size-3" />
                    Clear Uncategorised / Quick Links ({needsReviewCount + quickLinksCount})
                  </button>
                )}
              <div className="shrink-0 rounded-full border bg-card px-3 py-1 text-xs font-semibold text-foreground tabular-nums whitespace-nowrap">
                {completeRecipes.length} {completeRecipes.length === 1 ? "Recipe" : "Recipes"} ·{" "}
                {cookedCount} Cooked
              </div>
            </div>
          </div>

          {/* Multi-Tag Filter Cloud */}
          {tagCloud.length > 0 &&
            (viewMode === "recipes" || viewMode === "fridge") &&
            filter !== "quick_links" && (
              <div className="flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-2">
                <span className="mr-0.5 inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground whitespace-nowrap">
                  <Tags className="size-3 text-primary" />
                  Smart Tags:
                </span>
                {(tagsExpanded ? tagCloud : tagCloud.slice(0, 10)).map(({ tag, count }) => {
                  const isSelected = selectedTags.some(
                    (t) => t.toLowerCase() === tag.toLowerCase(),
                  );
                  return (
                    <button
                      key={tag}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => {
                        setSelectedTags((prev) =>
                          isSelected
                            ? prev.filter((t) => t.toLowerCase() !== tag.toLowerCase())
                            : [...prev, tag],
                        );
                      }}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition tabular-nums whitespace-nowrap",
                        isSelected
                          ? "border-primary bg-primary text-primary-foreground shadow-sm"
                          : "border-border bg-card text-foreground/85 hover:border-primary/45 hover:bg-terracotta-soft/45",
                      )}
                    >
                      <span>#{tag}</span>
                      <span className={cn("opacity-75", isSelected && "opacity-90")}>
                        ({count})
                      </span>
                    </button>
                  );
                })}
                {tagCloud.length > 10 && (
                  <button
                    type="button"
                    onClick={() => setTagsExpanded((prev) => !prev)}
                    className="rounded-full px-2 py-0.5 text-[11px] font-medium text-primary hover:underline whitespace-nowrap"
                  >
                    {tagsExpanded ? "Show fewer" : `+${tagCloud.length - 10} more tags`}
                  </button>
                )}
                {selectedTags.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedTags([])}
                    className="rounded-full px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground whitespace-nowrap"
                  >
                    Clear tags ({selectedTags.length})
                  </button>
                )}
              </div>
            )}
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

        {takeoutState &&
          viewMode !== "collections" &&
          viewMode !== "creators" &&
          viewMode !== "mealplan" &&
          viewMode !== "history" && (
            <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-accent/35 bg-sage-soft/65 px-4 py-3 shadow-card">
              <div className="space-y-0.5 text-sm">
                <div className="text-xs font-semibold uppercase tracking-wider text-accent">
                  🥡 Beat Delivery Mode · {takeoutState.takeoutDish}
                </div>
                <p className="font-semibold text-foreground">{takeoutState.headlineBanner}</p>
                <p className="text-xs text-muted-foreground">{takeoutState.savingsHighlight}</p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setTakeoutState(null)}
                className="shrink-0 rounded-full bg-card"
              >
                <X className="size-3.5" />
                Clear Takeout Match
              </Button>
            </div>
          )}

        {activeAiResult &&
          viewMode !== "collections" &&
          viewMode !== "creators" &&
          viewMode !== "mealplan" &&
          viewMode !== "history" && (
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
                  Tap fresh ingredients on hand — your{" "}
                  <strong className="font-medium text-foreground tabular-nums">
                    {staples.length} permanent Pantry Staples
                  </strong>{" "}
                  are automatically counted as Owned.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <PantryStaplesDialog />
                {(pantryItems.length > 0 || urgentItems.length > 0) && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setPantryItems([]);
                      setUrgentItems([]);
                    }}
                    className="rounded-full text-xs"
                  >
                    Clear ingredients
                  </Button>
                )}
              </div>
            </div>

            {/* ⚠️ Must Use Today (Expiring Soon Urgent Perishables) */}
            <div className="mt-4 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-amber-950 dark:text-amber-200">
                    ⚠️ Must Use Today (Expiring Soon)
                  </div>
                  <p className="text-[11px] text-amber-900/80 dark:text-amber-200/80">
                    Select 1–2 urgent perishables (e.g., spinach, paneer, mushrooms) to pin matching
                    quick recipes to the very top.
                  </p>
                </div>
                {urgentItems.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setUrgentItems([])}
                    className="text-xs font-medium text-amber-900 underline-offset-2 hover:underline dark:text-amber-200"
                  >
                    Reset Urgent ({urgentItems.length})
                  </button>
                )}
              </div>

              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {["Paneer", "Spinach", "Mushrooms", "Heavy Cream", "Tomatoes", "Fresh Herbs"].map(
                  (perishable) => {
                    const isUrgent = urgentItems.some(
                      (u) => u.toLowerCase() === perishable.toLowerCase(),
                    );
                    return (
                      <button
                        key={perishable}
                        type="button"
                        onClick={() => toggleUrgentItem(perishable)}
                        className={cn(
                          "rounded-full border px-3 py-1 text-xs font-medium transition whitespace-nowrap",
                          isUrgent
                            ? "border-amber-600 bg-amber-600 text-white"
                            : "border-amber-500/35 bg-card/85 text-foreground hover:border-amber-600",
                        )}
                      >
                        {isUrgent ? `⚠️ ${perishable}` : `+ ${perishable}`}
                      </button>
                    );
                  },
                )}
                <form onSubmit={handleAddUrgentSubmit} className="flex items-center gap-1.5">
                  <Input
                    value={urgentDraft}
                    onChange={(e) => setUrgentDraft(e.target.value)}
                    placeholder="Urgent item (e.g. avocado)…"
                    className="h-7 w-40 bg-card/90 text-xs"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    variant="secondary"
                    className="h-7 rounded-full px-2.5 text-xs"
                  >
                    Flag
                  </Button>
                </form>
              </div>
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
        {viewMode === "history" ? (
          <CookingHistoryView
            recipes={completeRecipes}
            onBrowseRecipes={() => setViewMode("recipes")}
          />
        ) : viewMode === "mealplan" ? (
          <MealPlannerView recipes={completeRecipes} />
        ) : viewMode === "creators" ? (
          <div className="space-y-6">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h1 className="text-3xl font-semibold sm:text-4xl">Favorite Creators Hub</h1>
                <p className="mt-1 text-sm text-muted-foreground">
                  Browse your most-saved YouTube channels, Instagram cooks, and Pinterest creators.
                </p>
              </div>
              <span className="text-sm text-muted-foreground tabular-nums">
                {creatorHub.length} {creatorHub.length === 1 ? "creator" : "creators"}
              </span>
            </div>

            {creatorHub.length === 0 ? (
              <div className="rounded-2xl border border-dashed bg-card p-10 text-center text-muted-foreground">
                <p className="text-sm">
                  No creator handles have been tagged yet. New YouTube, Instagram, and Pinterest
                  imports capture creator names automatically — or you can tag a creator directly on
                  any recipe page.
                </p>
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {creatorHub.map((creator) => {
                  const thumbs = creator.recipes.slice(0, 3);
                  return (
                    <button
                      key={creator.normalizedKey}
                      type="button"
                      onClick={() => {
                        setSelectedCreator(creator.creatorName);
                        setViewMode("recipes");
                      }}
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
                          <div className="text-[11px] font-medium uppercase tracking-wider text-accent">
                            {creator.platforms.join(" · ")}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 truncate text-lg font-semibold group-hover:text-primary">
                            <UserRound className="size-4 shrink-0 text-primary/75" />
                            <span className="truncate">{creator.creatorName}</span>
                          </div>
                        </div>
                        <span className="shrink-0 rounded-full bg-secondary px-2.5 py-1 text-xs font-semibold text-foreground tabular-nums">
                          {creator.recipeCount}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : viewMode === "collections" ? (
          selectedCookbook ? (
            <div className="space-y-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedCookbookId(null);
                      setShowBookRecipePicker(false);
                      setRenamingBookId(null);
                    }}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
                  >
                    <ArrowLeft className="size-3.5" /> Back to All Collections &amp; Cookbooks
                  </button>
                  {renamingBookId === selectedCookbook.id ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!renameBookDraft.trim()) return;
                        updateCookbookDetails(selectedCookbook.id, { name: renameBookDraft });
                        setRenamingBookId(null);
                        toast.success("Cookbook renamed");
                      }}
                      className="flex flex-wrap items-center gap-2 pt-1"
                    >
                      <Input
                        value={renameBookDraft}
                        onChange={(e) => setRenameBookDraft(e.target.value)}
                        className="h-9 w-64"
                        autoFocus
                      />
                      <Button type="submit" size="sm" className="rounded-full">
                        <Check className="size-3.5" /> Save
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setRenamingBookId(null)}
                        className="rounded-full"
                      >
                        Cancel
                      </Button>
                    </form>
                  ) : (
                    <>
                      <h1 className="text-3xl font-semibold sm:text-4xl">
                        {selectedCookbook.name}
                      </h1>
                      {selectedCookbook.description && (
                        <p className="text-sm text-muted-foreground">
                          {selectedCookbook.description}
                        </p>
                      )}
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setShowBookRecipePicker((v) => !v)}
                    className="rounded-full"
                  >
                    <Plus className="size-3.5" />
                    {showBookRecipePicker ? "Done Selecting" : "Add / Remove Recipes"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() =>
                      setPrintableConfig({
                        title: selectedCookbook.name,
                        subtitle: selectedCookbook.description,
                        recipes: selectedCookbookRecipes,
                      })
                    }
                    disabled={selectedCookbookRecipes.length === 0}
                    className="rounded-full"
                  >
                    <Printer className="size-3.5" />
                    Print / Save as PDF Cookbook
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setRenamingBookId(selectedCookbook.id);
                      setRenameBookDraft(selectedCookbook.name);
                    }}
                    className="rounded-full"
                    title="Rename cookbook"
                  >
                    <Pencil className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      deleteCookbook(selectedCookbook.id);
                      setSelectedCookbookId(null);
                      toast.success(`Deleted cookbook "${selectedCookbook.name}"`);
                    }}
                    className="rounded-full text-destructive hover:bg-destructive/10 hover:text-destructive"
                    title="Delete cookbook"
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </div>

              {showBookRecipePicker && (
                <div className="rounded-2xl border bg-card p-4 shadow-card">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm font-semibold">
                      Pick recipes for &ldquo;{selectedCookbook.name}&rdquo;
                    </div>
                    <Input
                      value={bookPickerQuery}
                      onChange={(e) => setBookPickerQuery(e.target.value)}
                      placeholder="Filter recipes…"
                      className="h-8 w-56 text-xs"
                    />
                  </div>
                  <div className="grid max-h-64 gap-2 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                    {data
                      .filter((r) => matchesQuery(r, bookPickerQuery))
                      .map((r) => {
                        const included = selectedCookbook.recipeIds.includes(r.id);
                        return (
                          <label
                            key={r.id}
                            className={cn(
                              "flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2 text-xs transition",
                              included
                                ? "border-primary/40 bg-terracotta-soft/45"
                                : "hover:bg-secondary/40",
                            )}
                          >
                            <Checkbox
                              checked={included}
                              onCheckedChange={() =>
                                toggleRecipeInCookbook(selectedCookbook.id, r.id)
                              }
                            />
                            <span className="truncate font-medium">{r.title}</span>
                          </label>
                        );
                      })}
                  </div>
                </div>
              )}

              {selectedCookbookRecipes.length === 0 ? (
                <div className="rounded-2xl border border-dashed bg-card p-10 text-center text-sm text-muted-foreground">
                  This cookbook doesn&apos;t have any recipes yet. Click{" "}
                  <strong>Add / Remove Recipes</strong> above or use{" "}
                  <strong>Save to Cookbook</strong> inside any recipe page!
                </div>
              ) : (
                <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {selectedCookbookRecipes.map((r) => (
                    <RecipeCard
                      key={r.id}
                      recipe={r}
                      onSelectCreator={(creator) => {
                        setSelectedCreator(creator);
                        setViewMode("recipes");
                        setSelectedCookbookId(null);
                      }}
                    />
                  ))}
                </div>
              )}
            </div>
          ) : selectedFolder ? (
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
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setPrintableConfig({
                        title: selectedFolder.title,
                        subtitle: `${selectedFolder.groupLabel} · Auto-Collection`,
                        recipes: selectedFolder.recipes,
                      })
                    }
                    className="rounded-full"
                  >
                    <Printer className="size-3.5" />
                    Print / Save as PDF Cookbook
                  </Button>
                  <span className="text-sm text-muted-foreground tabular-nums">
                    {selectedFolder.recipes.length}{" "}
                    {selectedFolder.recipes.length === 1 ? "recipe" : "recipes"}
                  </span>
                </div>
              </div>
              <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {selectedFolder.recipes.map((r) => (
                  <RecipeCard
                    key={r.id}
                    recipe={r}
                    onSelectCreator={(creator) => {
                      setSelectedCreator(creator);
                      setViewMode("recipes");
                      setSelectedFolderId(null);
                    }}
                  />
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-10">
              {/* Custom Cookbooks & Printable Playlists */}
              <section className="space-y-4">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <h1 className="text-3xl font-semibold sm:text-4xl">My Custom Cookbooks</h1>
                    <p className="mt-1 text-sm text-muted-foreground">
                      Curate personal playlists like &ldquo;Late Night Cravings&rdquo; or
                      &ldquo;Weekend Projects&rdquo; and export print-ready PDF cookbooks.
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => setShowNewBookForm((v) => !v)}
                    className="rounded-full"
                  >
                    <Plus className="size-4" />
                    New Cookbook
                  </Button>
                </div>

                {showNewBookForm && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!newBookName.trim()) {
                        toast.error("Give your cookbook a name first.");
                        return;
                      }
                      const created = createCookbook({
                        name: newBookName,
                        description: newBookDesc,
                      });
                      setNewBookName("");
                      setNewBookDesc("");
                      setShowNewBookForm(false);
                      setSelectedCookbookId(created.id);
                      setShowBookRecipePicker(true);
                      toast.success(`Created cookbook "${created.name}"`);
                    }}
                    className="space-y-3 rounded-2xl border bg-card p-4 shadow-card"
                  >
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="font-medium text-muted-foreground">Quick ideas:</span>
                      {COOKBOOK_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setNewBookName(preset)}
                          className="rounded-full border bg-secondary/50 px-2.5 py-0.5 text-xs transition hover:border-primary/40 hover:text-primary"
                        >
                          + {preset}
                        </button>
                      ))}
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Input
                        value={newBookName}
                        onChange={(e) => setNewBookName(e.target.value)}
                        placeholder="Cookbook title (e.g. Late Night Cravings)"
                        className="h-9"
                      />
                      <Input
                        value={newBookDesc}
                        onChange={(e) => setNewBookDesc(e.target.value)}
                        placeholder="Optional subtitle or occasion…"
                        className="h-9"
                      />
                    </div>
                    <div className="flex items-center justify-end gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setShowNewBookForm(false)}
                        className="rounded-full"
                      >
                        Cancel
                      </Button>
                      <Button type="submit" size="sm" className="rounded-full">
                        Create Cookbook
                      </Button>
                    </div>
                  </form>
                )}

                {cookbooks.length === 0 ? (
                  <div className="rounded-2xl border border-dashed bg-card p-6 text-center text-sm text-muted-foreground">
                    No custom cookbooks yet. Click <strong>New Cookbook</strong> above to start a
                    curated playlist!
                  </div>
                ) : (
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {cookbooks.map((cb) => {
                      const cbRecipes = getUniqueRecipesFromIds(data, cb.recipeIds);
                      const thumbs = cbRecipes.slice(0, 3);
                      return (
                        <button
                          key={cb.id}
                          type="button"
                          onClick={() => setSelectedCookbookId(cb.id)}
                          className="group flex flex-col overflow-hidden rounded-2xl border bg-card text-left shadow-card transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lift"
                        >
                          <div className="grid h-24 w-full grid-cols-3 gap-0.5 bg-muted">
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
                              <div className="flex items-center gap-1 text-[11px] font-medium uppercase tracking-wider text-primary">
                                <BookMarked className="size-3" />
                                Custom Cookbook
                              </div>
                              <div className="truncate text-lg font-semibold group-hover:text-primary">
                                {cb.name}
                              </div>
                              {cb.description && (
                                <div className="truncate text-xs text-muted-foreground">
                                  {cb.description}
                                </div>
                              )}
                            </div>
                            <span className="shrink-0 rounded-full bg-secondary px-2.5 py-1 text-xs font-semibold text-foreground tabular-nums">
                              {cbRecipes.length}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>

              <div className="flex items-end justify-between border-t pt-8">
                <div>
                  <h2 className="text-2xl font-semibold sm:text-3xl">Smart Auto-Collections</h2>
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
            {selectedCreator && (
              <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-primary/30 bg-terracotta-soft/50 px-4 py-2.5 text-sm shadow-card">
                <div className="flex items-center gap-2">
                  <UserRound className="size-4 text-primary" />
                  <span>
                    Showing recipes by{" "}
                    <strong className="text-foreground">{selectedCreator}</strong>
                  </span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setSelectedCreator(null);
                    if (searchParams.creator) {
                      void navigate({ to: "/vault", search: {}, replace: true });
                    }
                  }}
                  className="h-7 rounded-full bg-card px-3 text-xs"
                >
                  <X className="size-3.5" />
                  Clear Creator
                </Button>
              </div>
            )}

            <div className="mb-6 flex flex-wrap items-end justify-between gap-2">
              <div>
                <h1 className="text-3xl font-semibold sm:text-4xl">
                  {viewMode === "fridge"
                    ? pantryItems.length > 0 || staples.length > 0
                      ? "Ranked by what you have"
                      : "Fridge matcher"
                    : filter === "quick_links"
                      ? selectedQuickLinkCollection
                        ? `Saved Links · ${selectedQuickLinkCollection}`
                        : "Saved Links / Needs Caption"
                      : selectedCreator
                        ? `By ${selectedCreator}`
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
                {filter === "quick_links" && (
                  <p className="mt-1 text-sm text-muted-foreground">
                    Instagram links saved without public captions. Open any reel to view it, click
                    Retry Quick Links to re-extract with full AI parsing, or paste a caption /
                    screenshot.
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                {filter === "quick_links" && displayList.length > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={queueActive}
                    onClick={() => void retryQuickLinkRecipes(displayList)}
                    className="rounded-full"
                  >
                    <RotateCcw className="size-3.5" />
                    Retry Quick Links ({displayList.length})
                  </Button>
                )}
                {filter === "quick_links" && quickLinkRecipes.length > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={clearingBulk}
                    onClick={() => openClearModal("quick_links")}
                    className="rounded-full border-destructive/35 text-destructive hover:bg-destructive hover:text-destructive-foreground"
                  >
                    <Trash2 className="size-3.5" />
                    Clear Quick Links ({quickLinkRecipes.length})
                  </Button>
                )}
                {filter === "needs_review" &&
                  (incompleteRecipes.length > 0 || displayList.length > 0) && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={queueActive || clearingBulk}
                      onClick={() => {
                        const targets =
                          incompleteRecipes.length > 0 ? incompleteRecipes : displayList;
                        void retryQuickLinkRecipes(targets, {
                          label: "Retry All Incomplete",
                        });
                      }}
                      className="rounded-full"
                    >
                      <RotateCcw className="size-3.5" />
                      Retry All Incomplete (
                      {incompleteRecipes.length > 0 ? incompleteRecipes.length : displayList.length}
                      )
                    </Button>
                  )}
                {filter === "needs_review" && needsReviewRecipes.length > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={clearingBulk}
                    onClick={() => openClearModal("needs_review")}
                    className="rounded-full border-destructive/35 text-destructive hover:bg-destructive hover:text-destructive-foreground"
                  >
                    <Trash2 className="size-3.5" />
                    Clear Uncategorised ({needsReviewRecipes.length})
                  </Button>
                )}
                <span className="text-sm text-muted-foreground tabular-nums">
                  {displayList.length}{" "}
                  {filter === "quick_links"
                    ? displayList.length === 1
                      ? "saved link"
                      : "saved links"
                    : displayList.length === 1
                      ? "recipe"
                      : "recipes"}
                </span>
              </div>
            </div>

            {viewMode === "recipes" &&
              filter === "quick_links" &&
              quickLinkCollections.length > 0 && (
                <div className="mb-6 flex flex-wrap items-center gap-2 rounded-2xl border bg-card p-3 shadow-card">
                  <span className="mr-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground whitespace-nowrap">
                    Collection:
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedQuickLinkCollection(null)}
                    className={cn(
                      "rounded-full border px-3 py-1 text-xs font-medium transition tabular-nums whitespace-nowrap",
                      selectedQuickLinkCollection === null
                        ? "border-primary bg-primary text-primary-foreground"
                        : "bg-secondary/50 text-foreground hover:border-primary/40",
                    )}
                  >
                    All Collections ({quickLinkRecipes.length})
                  </button>
                  {quickLinkCollections.map((col) => {
                    const active =
                      selectedQuickLinkCollection?.toLowerCase() === col.name.toLowerCase();
                    return (
                      <button
                        key={col.name}
                        type="button"
                        onClick={() => setSelectedQuickLinkCollection(active ? null : col.name)}
                        className={cn(
                          "rounded-full border px-3 py-1 text-xs font-medium transition tabular-nums whitespace-nowrap",
                          active
                            ? "border-primary bg-primary text-primary-foreground"
                            : "bg-secondary/50 text-foreground hover:border-primary/40",
                        )}
                      >
                        {col.name} ({col.count})
                      </button>
                    );
                  })}
                </div>
              )}

            {displayList.length ? (
              <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {displayList.map((r) => (
                  <RecipeCard
                    key={r.id}
                    recipe={r}
                    pantryMatch={pantryMatches?.byId.get(r.id)}
                    cravingNote={activeAiResult?.cravingNotesById?.get(r.id)}
                    takeoutMatch={takeoutState?.notesById.get(r.id)}
                    onSelectCreator={(creator) => {
                      setSelectedCreator(creator);
                      setViewMode("recipes");
                    }}
                  />
                ))}
              </div>
            ) : (
              <div className="rounded-2xl border border-dashed bg-card p-12 text-center text-muted-foreground">
                <p>
                  {filter === "quick_links"
                    ? q || selectedQuickLinkCollection
                      ? "No saved links match this collection or search filter."
                      : "No saved Instagram links waiting for captions!"
                    : filter === "needs_review"
                      ? "All synced recipes look clean and categorized!"
                      : activeMood === "must_try"
                        ? "No recipes in your Must-Try Queue yet. Tap the flame icon on any recipe card to queue it!"
                        : filter === "cooked"
                          ? "No recipes marked as Cooked yet. Open any recipe and click Mark Cooked!"
                          : "Nothing matches yet. Try another search or import a new video."}
                </p>
                {(q ||
                  activeMood ||
                  filter !== "all" ||
                  selectedCreator ||
                  selectedQuickLinkCollection ||
                  selectedTags.length > 0) && (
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
                    {selectedQuickLinkCollection && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setSelectedQuickLinkCollection(null)}
                        className="rounded-full"
                      >
                        All Collections
                      </Button>
                    )}
                    {(activeMood ||
                      filter !== "all" ||
                      selectedCreator ||
                      selectedTags.length > 0) && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setActiveMood(null);
                          setFilter("all");
                          setSelectedQuickLinkCollection(null);
                          setSelectedCreator(null);
                          setSelectedTags([]);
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

      <PrintableCookbookModal
        open={Boolean(printableConfig)}
        onOpenChange={(isOpen) => {
          if (!isOpen) setPrintableConfig(null);
        }}
        title={printableConfig?.title ?? "SyncChef Cookbook"}
        subtitle={printableConfig?.subtitle}
        recipes={printableConfig?.recipes ?? []}
      />

      <AlertDialog
        open={Boolean(clearScope)}
        onOpenChange={(isOpen) => {
          if (!isOpen && !clearingBulk) setClearScope(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Clear{" "}
              {clearScope === "quick_links"
                ? "Quick Link Recipes"
                : clearScope === "needs_review"
                  ? "Uncategorised Recipes"
                  : "Uncategorised & Quick Link Recipes"}
              ?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This permanently deletes {clearTargetRecipes.length}{" "}
              {clearTargetRecipes.length === 1 ? "recipe" : "recipes"} from your vault. Complete
              recipes with extracted ingredients and categories stay untouched.
            </AlertDialogDescription>
          </AlertDialogHeader>

          {quickLinksCount > 0 && needsReviewCount > 0 && (
            <div className="flex flex-wrap gap-2 py-1">
              {(
                [
                  {
                    id: "both" as const,
                    label: `Both (${needsReviewCount + quickLinksCount})`,
                  },
                  {
                    id: "quick_links" as const,
                    label: `Quick Links (${quickLinksCount})`,
                  },
                  {
                    id: "needs_review" as const,
                    label: `Uncategorised (${needsReviewCount})`,
                  },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={clearingBulk}
                  onClick={() => setClearScope(opt.id)}
                  className={cn(
                    "rounded-full border px-3 py-1 text-xs font-medium transition tabular-nums",
                    clearScope === opt.id
                      ? "border-primary bg-primary text-primary-foreground"
                      : "bg-secondary/50 text-foreground hover:border-primary/40",
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          <AlertDialogFooter>
            <AlertDialogCancel disabled={clearingBulk}>Cancel</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              disabled={clearingBulk || clearTargetRecipes.length === 0}
              onClick={() => void handleConfirmBulkClear()}
            >
              {clearingBulk ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" />
                  Clearing…
                </>
              ) : (
                <>
                  <Trash2 className="size-3.5" />
                  Delete {clearTargetRecipes.length}
                </>
              )}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
