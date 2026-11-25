import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Camera,
  Check,
  Clock,
  ExternalLink,
  Flame,
  Loader2,
  Plus,
  RotateCcw,
  ShoppingCart,
  Sparkles,
  Star,
  Trash2,
  UserRound,
} from "lucide-react";
import { toast } from "sonner";
import { useSyncQueue } from "@/contexts/SyncQueueContext";
import { getRecipeCreatorName } from "@/lib/companion-meta";
import { isSafeHttpUrl } from "@/lib/import-parsers";
import {
  deleteRecipeFromVault,
  saveRecipeMustTry,
  useRecipeCompanionMeta,
  type Recipe,
} from "@/lib/recipes";
import {
  deriveSensoryFlavorBadges,
  getLowCleanupEffortLabel,
  getQuickLinkCardDetails,
  getRecipeSmartTags,
  getRecipeSyncErrorReason,
  isQuickLinkRecipe,
  needsRecipeReview,
  type PantryMatchResult,
} from "@/lib/power-features";
import { addRecipeToShoppingList } from "@/lib/shopping-list";
import { CompleteCaptionDialog } from "./CompleteCaptionDialog";
import { PlatformBadge } from "./PlatformBadge";
import { cn } from "@/lib/utils";

export function RecipeCard({
  recipe,
  pantryMatch,
  cravingNote,
  takeoutMatch,
  onSelectCreator,
}: {
  recipe: Recipe;
  pantryMatch?: PantryMatchResult | undefined;
  cravingNote?: string | undefined;
  takeoutMatch?: { whyBetterHomemade: string; readyInLabel: string } | undefined;
  onSelectCreator?: ((creatorName: string) => void) | undefined;
}) {
  const qc = useQueryClient();
  const { retryQuickLinkRecipes, retrySingleRecipe } = useSyncQueue();
  const [addedFeedback, setAddedFeedback] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  const [reExtracting, setReExtracting] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [mustTryBusy, setMustTryBusy] = useState(false);
  const [captionDialogOpen, setCaptionDialogOpen] = useState(false);
  const [retryingQuick, setRetryingQuick] = useState(false);
  const [retryingSingle, setRetryingSingle] = useState(false);
  const meta = useRecipeCompanionMeta(recipe);

  const creatorName = getRecipeCreatorName(recipe);
  const isMustTry = Boolean(meta.mustTry);
  const isPendingOffline = recipe.sync_status === "pending_offline";
  const isQueuedPending = recipe.sync_status === "pending";
  const isExtractingNow = recipe.sync_status === "extracting" || retryingSingle;
  const isSyncError = !isExtractingNow && recipe.sync_status === "error";
  const isLiveSyncCard = isQueuedPending || isExtractingNow || isSyncError;
  const isQuickLink = !isPendingOffline && !isLiveSyncCard && isQuickLinkRecipe(recipe);
  const quickLinkInfo = isQuickLink ? getQuickLinkCardDetails(recipe) : null;
  const syncErrorReason = isSyncError ? getRecipeSyncErrorReason(recipe) : null;
  const safeSourceUrl = isSafeHttpUrl(recipe.source_url) ? recipe.source_url : "#";
  const isNeedsReview =
    !isPendingOffline && !isLiveSyncCard && !isQuickLink && needsRecipeReview(recipe);
  const flavorBadges = deriveSensoryFlavorBadges(recipe);
  const cleanupLabel = getLowCleanupEffortLabel(recipe);
  const smartTags = getRecipeSmartTags(recipe, meta).filter((t) => {
    const lower = t.toLowerCase();
    if (lower === "pending sync") return false;
    if (isQuickLink && (lower === "quick link" || lower === "needs caption")) return false;
    return true;
  });
  const ings = recipe.recipe_ingredients.slice(0, 4);

  function handleAddToGrocery(e: React.MouseEvent<HTMLButtonElement>) {
    e.preventDefault();
    e.stopPropagation();
    if (recipe.recipe_ingredients.length === 0) {
      toast.info("This recipe doesn't have extracted ingredients yet.");
      return;
    }
    const res = addRecipeToShoppingList(recipe);
    setAddedFeedback(true);
    window.setTimeout(() => setAddedFeedback(false), 1800);
    if (res.addedCount > 0) {
      toast.success(`Added ${res.addedCount} ingredients from "${recipe.title}"`);
    } else {
      toast.info(`"${recipe.title}" ingredients are already in your Shopping List`);
    }
  }

  async function handleToggleMustTry(e: React.MouseEvent<HTMLButtonElement>) {
    e.preventDefault();
    e.stopPropagation();
    if (mustTryBusy) return;
    setMustTryBusy(true);
    const nextState = !isMustTry;
    try {
      await saveRecipeMustTry(recipe, nextState);
      void qc.invalidateQueries({ queryKey: ["recipes"] });
      toast.success(
        nextState
          ? `Added "${recipe.title}" to Must-Try Queue`
          : `Removed "${recipe.title}" from Must-Try Queue`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to update Must-Try Queue.";
      toast.error(msg);
    } finally {
      setMustTryBusy(false);
    }
  }

  async function handleReExtract(e: React.MouseEvent<HTMLButtonElement>) {
    e.preventDefault();
    e.stopPropagation();
    if (reExtracting || removing) return;
    setReExtracting(true);
    try {
      await retrySingleRecipe(recipe, { forceDeepVideo: true });
    } finally {
      setReExtracting(false);
    }
  }

  async function handleRemoveNonRecipe(e: React.MouseEvent<HTMLButtonElement>) {
    e.preventDefault();
    e.stopPropagation();
    if (removing || reExtracting) return;
    setRemoving(true);
    try {
      await deleteRecipeFromVault(recipe.id);
      qc.setQueryData<Recipe[]>(["recipes"], (prev = []) =>
        prev.filter((item) => item.id !== recipe.id),
      );
      void qc.invalidateQueries({ queryKey: ["recipes"] });
      toast.success(`Removed "${recipe.title}" from your vault`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not remove item.";
      toast.error(msg);
    } finally {
      setRemoving(false);
    }
  }

  async function handleRetrySingle(e: React.MouseEvent<HTMLButtonElement>) {
    e.preventDefault();
    e.stopPropagation();
    if (retryingSingle || removing) return;
    setRetryingSingle(true);
    try {
      await retrySingleRecipe(recipe);
    } finally {
      setRetryingSingle(false);
    }
  }

  const missingSummary = pantryMatch
    ? pantryMatch.missingIngredients.length === 0
      ? "All ingredients on hand"
      : pantryMatch.missingIngredients.length <= 2
        ? `Missing: ${pantryMatch.missingIngredients.join(", ")}`
        : `Missing: ${pantryMatch.missingIngredients.slice(0, 2).join(", ")} +${pantryMatch.missingIngredients.length - 2} more`
    : null;

  return (
    <>
      <article className="group flex flex-col overflow-hidden rounded-2xl border bg-card shadow-card transition-all duration-300 hover:-translate-y-1 hover:shadow-lift">
        <div className="relative aspect-[4/3] overflow-hidden bg-muted">
          <Link
            to="/recipes/$id"
            params={{ id: recipe.id }}
            className="block size-full"
            aria-label={`View ${quickLinkInfo ? quickLinkInfo.displayTitle : recipe.title}`}
          >
            {isQuickLink && quickLinkInfo ? (
              recipe.thumbnail_url && !imgFailed ? (
                <div className="relative size-full">
                  <img
                    src={recipe.thumbnail_url}
                    alt={quickLinkInfo.displayTitle}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    onError={() => setImgFailed(true)}
                    className="size-full object-cover transition-transform duration-500 group-hover:scale-105"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent" />
                  <div className="absolute inset-x-3.5 bottom-3 text-white">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-white/85">
                      Saved Link · Needs Caption
                    </div>
                    <div className="mt-0.5 truncate font-display text-lg font-semibold leading-tight">
                      {quickLinkInfo.headerLabel}
                    </div>
                  </div>
                </div>
              ) : (
                <div
                  className={cn(
                    "relative flex size-full flex-col justify-end p-4 text-white",
                    recipe.platform === "pinterest"
                      ? "bg-gradient-to-br from-[#BD081C] via-[#9E0B22] to-[#4A0510]"
                      : "bg-gradient-to-br from-[#833AB4] via-[#E1306C] to-[#F77737]",
                  )}
                >
                  <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/30 to-black/20" />
                  <div className="relative z-10 space-y-1 pt-8">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-white/85">
                      Saved Link · Needs Caption
                    </div>
                    <div className="line-clamp-2 font-display text-xl font-semibold leading-tight text-white">
                      {quickLinkInfo.headerLabel}
                    </div>
                    {(quickLinkInfo.creatorName || quickLinkInfo.shortcode) && (
                      <div className="truncate text-xs font-medium text-white/90">
                        {[quickLinkInfo.creatorName, quickLinkInfo.shortcode]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    )}
                  </div>
                </div>
              )
            ) : recipe.thumbnail_url && !imgFailed ? (
              <img
                src={recipe.thumbnail_url}
                alt={recipe.title}
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={() => setImgFailed(true)}
                className="size-full object-cover transition-transform duration-500 group-hover:scale-105"
              />
            ) : (
              <div className="grid size-full place-items-center bg-secondary/70 font-display text-2xl font-medium text-muted-foreground">
                {recipe.title.slice(0, 1).toUpperCase()}
              </div>
            )}
          </Link>
          <PlatformBadge
            platform={recipe.platform}
            className="pointer-events-none absolute left-3 top-3"
          />
          <button
            type="button"
            onClick={(e) => void handleToggleMustTry(e)}
            aria-pressed={isMustTry}
            aria-label={isMustTry ? "Remove from Must-Try Queue" : "Add to Must-Try Queue"}
            title={isMustTry ? "In Must-Try Queue (click to remove)" : "Save to Must-Try Queue"}
            className={cn(
              "absolute right-3 top-3 grid size-8 place-items-center rounded-full border transition",
              isMustTry
                ? "border-primary bg-primary text-primary-foreground shadow-sm"
                : "border-border/70 bg-card/90 text-foreground hover:border-primary/50 hover:bg-card hover:text-primary",
            )}
          >
            <Flame className={cn("size-4", isMustTry && "fill-current")} />
          </button>
        </div>

        <div className="flex flex-1 flex-col gap-2.5 p-4">
          <Link to="/recipes/$id" params={{ id: recipe.id }} className="flex flex-col gap-2.5">
            {pantryMatch && (
              <div className="space-y-1">
                {pantryMatch.matchedUrgentItems.length > 0 && (
                  <div className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-xs font-semibold text-amber-900 dark:text-amber-200">
                    ⚠️ Must Use Today: {pantryMatch.matchedUrgentItems.join(", ")}
                  </div>
                )}
                <div
                  className={cn(
                    "rounded-lg border px-2.5 py-1.5 text-xs font-medium tabular-nums",
                    pantryMatch.matchPercent >= 70
                      ? "border-accent/30 bg-sage-soft/75 text-accent"
                      : pantryMatch.matchPercent > 0
                        ? "border-primary/25 bg-terracotta-soft/70 text-primary"
                        : "border-border bg-secondary/60 text-muted-foreground",
                  )}
                  title={
                    pantryMatch.missingIngredients.length > 0
                      ? `Missing: ${pantryMatch.missingIngredients.join(", ")}`
                      : "All ingredients matched"
                  }
                >
                  <span className="font-semibold">{pantryMatch.matchPercent}% Match</span>
                  {missingSummary && <span className="font-normal"> • {missingSummary}</span>}
                </div>
              </div>
            )}

            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate font-medium uppercase tracking-wider text-accent">
                {isQuickLink && quickLinkInfo
                  ? quickLinkInfo.collectionName || "Saved Link"
                  : recipe.cuisine.join(" · ") || "Uncategorized"}
              </span>
              {isQuickLink && quickLinkInfo?.shortcode ? (
                <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                  {quickLinkInfo.shortcode}
                </span>
              ) : recipe.prep_time_minutes != null ? (
                <span className="flex shrink-0 items-center gap-1 text-muted-foreground tabular-nums">
                  <Clock className="size-3.5" />
                  {recipe.prep_time_minutes} min
                </span>
              ) : null}
            </div>

            <h3 className="text-lg font-semibold leading-snug">
              {quickLinkInfo ? quickLinkInfo.displayTitle : recipe.title}
            </h3>
          </Link>

          {creatorName && (
            <div className="flex items-center gap-1 text-xs text-muted-foreground">
              <UserRound className="size-3 shrink-0 text-primary/70" />
              {onSelectCreator ? (
                <button
                  type="button"
                  onClick={() => onSelectCreator(creatorName)}
                  className="truncate font-medium text-foreground/80 transition hover:text-primary hover:underline"
                  title={`Filter vault by ${creatorName}`}
                >
                  by {creatorName}
                </button>
              ) : (
                <span className="truncate font-medium text-foreground/80">by {creatorName}</span>
              )}
            </div>
          )}

          <Link
            to="/recipes/$id"
            params={{ id: recipe.id }}
            className="flex flex-1 flex-col gap-2.5"
          >
            {cravingNote && (
              <div className="rounded-lg border border-primary/25 bg-terracotta-soft/50 px-2.5 py-1.5 text-xs leading-snug text-foreground">
                <span className="font-semibold text-primary">Hits the craving: </span>
                {cravingNote}
              </div>
            )}

            {takeoutMatch && (
              <div className="rounded-lg border border-accent/35 bg-sage-soft/60 px-2.5 py-1.5 text-xs leading-snug text-foreground">
                <div className="font-semibold text-accent">🥡 {takeoutMatch.readyInLabel}</div>
                <div className="mt-0.5 text-muted-foreground">{takeoutMatch.whyBetterHomemade}</div>
              </div>
            )}

            {isExtractingNow && (
              <div className="flex items-center gap-1.5 rounded-lg border border-primary/35 bg-terracotta-soft/75 px-2.5 py-1.5 text-[11px] font-semibold text-primary">
                <Loader2 className="size-3.5 shrink-0 animate-spin" />
                <span>Extracting recipe…</span>
              </div>
            )}

            {isQueuedPending && !isExtractingNow && (
              <div className="rounded-lg border border-border bg-secondary/70 px-2.5 py-1.5 text-[11px] font-semibold text-foreground/85">
                Queued — waiting in batch
              </div>
            )}

            {isSyncError && (
              <div className="flex items-start gap-1.5 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-[11px] font-medium text-destructive">
                <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
                <span className="line-clamp-2">
                  Failed{syncErrorReason ? `: ${syncErrorReason}` : ""}
                </span>
              </div>
            )}

            {isPendingOffline && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-900 dark:text-amber-200">
                ⏳ Pending Sync — Auto-extracts when online
              </div>
            )}

            {(flavorBadges.length > 0 ||
              cleanupLabel ||
              smartTags.length > 0 ||
              meta.journal?.cooked ||
              meta.journal?.rating ||
              meta.nutrition ||
              isMustTry) && (
              <div className="space-y-1">
                {(cleanupLabel || flavorBadges.length > 0) && (
                  <div className="truncate text-[11px] font-medium text-primary/90">
                    {[cleanupLabel, ...flavorBadges].filter(Boolean).join(" · ")}
                  </div>
                )}
                {smartTags.length > 0 && (
                  <div className="truncate text-[11px] font-medium text-muted-foreground">
                    #{smartTags.slice(0, 3).join(" · #")}
                    {smartTags.length > 3 ? ` · +${smartTags.length - 3}` : ""}
                  </div>
                )}
                {(meta.journal?.cooked || meta.journal?.rating || meta.nutrition || isMustTry) && (
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums">
                    {isMustTry && <span className="font-medium text-primary">Must-Try</span>}
                    {isMustTry &&
                      (meta.journal?.cooked || meta.journal?.rating || meta.nutrition) && (
                        <span aria-hidden="true">·</span>
                      )}
                    {meta.journal?.cooked && (
                      <span className="font-medium text-accent">Cooked</span>
                    )}
                    {meta.journal?.cooked && (meta.journal?.rating || meta.nutrition) && (
                      <span aria-hidden="true">·</span>
                    )}
                    {meta.journal?.rating != null && meta.journal.rating > 0 && (
                      <span className="inline-flex items-center gap-0.5 font-medium text-foreground">
                        <Star className="size-3 fill-primary text-primary" />
                        {meta.journal.rating}/5
                      </span>
                    )}
                    {meta.journal?.rating && meta.nutrition && <span aria-hidden="true">·</span>}
                    {meta.nutrition && <span>{meta.nutrition.calories} kcal</span>}
                  </div>
                )}
              </div>
            )}

            {isLiveSyncCard ? (
              <p className="line-clamp-2 text-xs text-muted-foreground">
                {isExtractingNow
                  ? "Fetching post metadata and parsing ingredients & steps…"
                  : isQueuedPending
                    ? "Queued in your Vault. Processing automatically 1 URL at a time, or extract now."
                    : "Extraction paused or timed out. Click Resume to retry this item directly."}
              </p>
            ) : isQuickLink ? (
              <div className="space-y-1.5">
                {quickLinkInfo?.failureReason && (
                  <div className="flex items-start gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] font-medium text-amber-800 dark:text-amber-300">
                    <AlertCircle className="mt-0.5 size-3 shrink-0" />
                    <span className="line-clamp-2">{quickLinkInfo.failureReason}</span>
                  </div>
                )}
                <p className="line-clamp-2 text-xs text-muted-foreground">
                  Link &amp; collection saved. Open on{" "}
                  {recipe.platform === "pinterest" ? "Pinterest" : "Instagram"} and paste the
                  caption or upload a screenshot to extract ingredients.
                </p>
              </div>
            ) : ings.length > 0 ? (
              <p className="line-clamp-2 text-xs text-muted-foreground">
                {ings.map((i) => i.canonical_name).join(" · ")}
                {recipe.recipe_ingredients.length > 4
                  ? ` · +${recipe.recipe_ingredients.length - 4} more`
                  : ""}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                {recipe.flavor_profile ||
                  "No ingredients extracted yet — re-extract from video or remove."}
              </p>
            )}
          </Link>

          <div className="mt-auto space-y-2 border-t pt-2.5">
            {isLiveSyncCard && (
              <div className="flex gap-1.5">
                <button
                  type="button"
                  disabled={isExtractingNow || removing}
                  onClick={(e) => void handleRetrySingle(e)}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-primary/35 bg-terracotta-soft/70 px-3 py-1.5 text-xs font-medium text-primary transition hover:bg-primary hover:text-primary-foreground whitespace-nowrap disabled:opacity-60"
                >
                  {isExtractingNow ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin" />
                      Extracting…
                    </>
                  ) : (
                    <>
                      <RotateCcw className="size-3.5 shrink-0" />
                      {isSyncError ? "Resume" : "Extract Now"}
                    </>
                  )}
                </button>
                <button
                  type="button"
                  disabled={removing || isExtractingNow}
                  onClick={(e) => void handleRemoveNonRecipe(e)}
                  aria-label={`Remove ${recipe.title}`}
                  title="Remove from vault"
                  className="inline-flex items-center justify-center gap-1 rounded-lg border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-xs font-medium text-destructive transition hover:bg-destructive hover:text-destructive-foreground disabled:opacity-60"
                >
                  {removing ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="size-3.5" />
                  )}
                </button>
              </div>
            )}

            {isNeedsReview && (
              <div className="grid grid-cols-1 gap-1.5">
                <button
                  type="button"
                  disabled={reExtracting || removing}
                  onClick={(e) => void handleReExtract(e)}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-primary/35 bg-terracotta-soft/70 px-3 py-1.5 text-xs font-medium text-primary transition hover:bg-primary hover:text-primary-foreground whitespace-nowrap disabled:opacity-60"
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
                </button>
                <button
                  type="button"
                  disabled={removing || reExtracting}
                  onClick={(e) => void handleRemoveNonRecipe(e)}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-1.5 text-xs font-medium text-destructive transition hover:bg-destructive hover:text-destructive-foreground whitespace-nowrap disabled:opacity-60"
                >
                  {removing ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin" />
                      Removing…
                    </>
                  ) : (
                    <>
                      <Trash2 className="size-3.5" />
                      🗑️ Remove Non-Recipe
                    </>
                  )}
                </button>
              </div>
            )}

            {isQuickLink && (
              <div className="grid grid-cols-1 gap-1.5">
                <div className="flex gap-1.5">
                  <a
                    href={safeSourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border bg-secondary/50 px-3 py-1.5 text-xs font-medium text-foreground transition hover:border-primary/40 hover:text-primary whitespace-nowrap"
                  >
                    <ExternalLink className="size-3.5 shrink-0" />
                    Open
                  </a>
                  <button
                    type="button"
                    disabled={retryingQuick || isExtractingNow}
                    onClick={async (e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setRetryingQuick(true);
                      try {
                        await retryQuickLinkRecipes([recipe]);
                      } finally {
                        setRetryingQuick(false);
                      }
                    }}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-primary/35 bg-terracotta-soft/70 px-3 py-1.5 text-xs font-medium text-primary transition hover:bg-primary hover:text-primary-foreground whitespace-nowrap disabled:opacity-60"
                  >
                    {retryingQuick ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <RotateCcw className="size-3.5 shrink-0" />
                    )}
                    Retry
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setCaptionDialogOpen(true)}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-primary/35 bg-terracotta-soft/70 px-3 py-1.5 text-xs font-medium text-primary transition hover:bg-primary hover:text-primary-foreground whitespace-nowrap"
                >
                  <Camera className="size-3.5 shrink-0" />✨ Paste Caption / Screenshot
                </button>
              </div>
            )}

            {!isLiveSyncCard && !isNeedsReview && !isQuickLink && (
              <button
                type="button"
                onClick={handleAddToGrocery}
                className={cn(
                  "inline-flex w-full items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition whitespace-nowrap",
                  addedFeedback
                    ? "border-accent/40 bg-sage-soft text-accent"
                    : "bg-secondary/40 text-foreground hover:border-primary/40 hover:bg-terracotta-soft/60 hover:text-primary",
                )}
              >
                {addedFeedback ? (
                  <>
                    <Check className="size-3.5" />
                    Added to Grocery List
                  </>
                ) : (
                  <>
                    <Plus className="size-3.5" />
                    <ShoppingCart className="size-3.5" />
                    Add to Grocery List
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </article>
      {isQuickLink && (
        <CompleteCaptionDialog
          recipe={recipe}
          open={captionDialogOpen}
          onOpenChange={setCaptionDialogOpen}
        />
      )}
    </>
  );
}
