import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  Check,
  Clock,
  Flame,
  Loader2,
  Plus,
  ShoppingCart,
  Sparkles,
  Star,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import {
  deleteRecipeFromVault,
  saveRecipeMustTry,
  updateRecipeAfterReExtract,
  useRecipeCompanionMeta,
  type Recipe,
} from "@/lib/recipes";
import { needsRecipeReview, type PantryMatchResult } from "@/lib/power-features";
import { addRecipeToShoppingList } from "@/lib/shopping-list";
import { extractRecipeFn } from "@/lib/sync-server-fns";
import { PlatformBadge } from "./PlatformBadge";
import { cn } from "@/lib/utils";

export function RecipeCard({
  recipe,
  pantryMatch,
}: {
  recipe: Recipe;
  pantryMatch?: PantryMatchResult | undefined;
}) {
  const qc = useQueryClient();
  const [addedFeedback, setAddedFeedback] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  const [reExtracting, setReExtracting] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [mustTryBusy, setMustTryBusy] = useState(false);
  const meta = useRecipeCompanionMeta(recipe);

  const isMustTry = Boolean(meta.mustTry);
  const isNeedsReview = needsRecipeReview(recipe);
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
      const res = await extractRecipeFn({
        data: {
          url: recipe.source_url,
          hintTitle: recipe.title,
          forceDeepVideo: true,
        },
      });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      const updated = await updateRecipeAfterReExtract(recipe, res.recipe);
      qc.setQueryData<Recipe[]>(["recipes"], (prev = []) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      qc.setQueryData<Recipe | null>(["recipes", updated.id], updated);
      void qc.invalidateQueries({ queryKey: ["recipes"] });

      if (needsRecipeReview(updated)) {
        toast.info("Still looks like a non-recipe clip — you can remove it cleanly below.");
      } else {
        toast.success(`Extracted "${updated.title}" cleanly from video!`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not re-extract recipe from video.";
      toast.error(msg);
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

  const missingSummary = pantryMatch
    ? pantryMatch.missingIngredients.length === 0
      ? "All ingredients on hand"
      : pantryMatch.missingIngredients.length <= 2
        ? `Missing: ${pantryMatch.missingIngredients.join(", ")}`
        : `Missing: ${pantryMatch.missingIngredients.slice(0, 2).join(", ")} +${pantryMatch.missingIngredients.length - 2} more`
    : null;

  return (
    <Link
      to="/recipes/$id"
      params={{ id: recipe.id }}
      className="group flex flex-col overflow-hidden rounded-2xl border bg-card shadow-card transition-all duration-300 hover:-translate-y-1 hover:shadow-lift"
    >
      <div className="relative aspect-[4/3] overflow-hidden bg-muted">
        {recipe.thumbnail_url && !imgFailed ? (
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
        <PlatformBadge platform={recipe.platform} className="absolute left-3 top-3" />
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
        {pantryMatch && (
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
        )}

        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="truncate font-medium uppercase tracking-wider text-accent">
            {recipe.cuisine.join(" · ") || "Uncategorized"}
          </span>
          {recipe.prep_time_minutes != null && (
            <span className="flex shrink-0 items-center gap-1 text-muted-foreground tabular-nums">
              <Clock className="size-3.5" />
              {recipe.prep_time_minutes} min
            </span>
          )}
        </div>

        <h3 className="text-lg font-semibold leading-snug">{recipe.title}</h3>

        {(meta.journal?.cooked || meta.journal?.rating || meta.nutrition || isMustTry) && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums">
            {isMustTry && <span className="font-medium text-primary">Must-Try</span>}
            {isMustTry && (meta.journal?.cooked || meta.journal?.rating || meta.nutrition) && (
              <span aria-hidden="true">·</span>
            )}
            {meta.journal?.cooked && <span className="font-medium text-accent">Cooked</span>}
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

        {ings.length > 0 ? (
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

        <div className="mt-auto space-y-2 border-t pt-2.5">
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

          {!isNeedsReview && (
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
    </Link>
  );
}
