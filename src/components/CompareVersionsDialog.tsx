import { useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Clock, ExternalLink, Loader2, Scale, Sparkles, Utensils } from "lucide-react";
import { toast } from "sonner";
import { getRecipeCreatorName as readCreator } from "@/lib/companion-meta";
import type { Recipe as VaultRecipe } from "@/lib/recipes";
import { findSimilarDishGroups, type SimilarDishGroup } from "@/lib/power-features";
import type { VersionComparisonResult } from "@/lib/extractor.server";
import { compareRecipeVersionsFn } from "@/lib/sync-server-fns";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { PlatformBadge } from "@/components/PlatformBadge";
import { cn } from "@/lib/utils";

export function CompareVersionsDialog({
  recipes,
  preselectedRecipes,
  triggerLabel,
  compact = false,
}: {
  recipes: VaultRecipe[];
  preselectedRecipes?: VaultRecipe[] | undefined;
  triggerLabel?: string | undefined;
  compact?: boolean | undefined;
}) {
  const [open, setOpen] = useState(false);
  const groups = useMemo(() => findSimilarDishGroups(recipes), [recipes]);
  const [selectedGroupId, setSelectedGroupId] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [comparison, setComparison] = useState<VersionComparisonResult | null>(null);

  const activeGroup: SimilarDishGroup | null = useMemo(() => {
    if (preselectedRecipes && preselectedRecipes.length >= 2) {
      return {
        id: "preselected",
        dishName: preselectedRecipes[0]?.title ?? "Similar Dish",
        recipes: preselectedRecipes.slice(0, 5),
      };
    }
    if (groups.length === 0) return null;
    return groups.find((g) => g.id === selectedGroupId) ?? groups[0] ?? null;
  }, [preselectedRecipes, groups, selectedGroupId]);

  useEffect(() => {
    if (!open || !activeGroup || activeGroup.recipes.length < 2) return;
    let cancelled = false;
    setBusy(true);
    setError(null);
    setComparison(null);

    void compareRecipeVersionsFn({
      data: {
        dishTopic: activeGroup.dishName,
        recipes: activeGroup.recipes.slice(0, 5).map((r) => ({
          id: r.id,
          title: r.title,
          platform: r.platform,
          creatorName: readCreator(r),
          prepTimeMinutes: r.prep_time_minutes,
          difficulty: r.difficulty,
          equipment: r.equipment,
          flavorProfile: r.flavor_profile,
          ingredients: r.recipe_ingredients.map((i) => i.display_text),
          instructions: Array.isArray(r.instructions)
            ? r.instructions.map(String).slice(0, 12)
            : [],
        })),
      },
    })
      .then((res) => {
        if (!cancelled) setComparison(res);
      })
      .catch((err) => {
        if (!cancelled) {
          const msg =
            err instanceof Error ? err.message : "Could not compare recipe versions right now.";
          setError(msg);
          toast.error(msg);
        }
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, activeGroup]);

  if (!preselectedRecipes && groups.length === 0) {
    return null;
  }

  const recipeById = new Map((activeGroup?.recipes ?? []).map((r) => [r.id, r]));

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={cn(
            "shrink-0 rounded-full border-primary/30 bg-terracotta-soft/55 text-primary hover:bg-terracotta-soft whitespace-nowrap",
            compact && "h-8 px-3 text-xs",
          )}
        >
          <Scale className="size-3.5" />
          <span>{triggerLabel ?? `⚖️ Compare Versions (${groups.length})`}</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle className="font-display text-2xl">⚖️ Compare Recipe Versions</DialogTitle>
          <DialogDescription>
            Side-by-side breakdown contrasting prep time, key ingredients, and techniques across
            your saved versions.
          </DialogDescription>
        </DialogHeader>

        {!preselectedRecipes && groups.length > 1 && (
          <div className="flex flex-wrap items-center gap-2 border-b pb-3">
            <span className="text-xs font-medium text-muted-foreground">Detected dishes:</span>
            {groups.map((g) => {
              const isSelected = activeGroup?.id === g.id;
              return (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => setSelectedGroupId(g.id)}
                  className={cn(
                    "rounded-full border px-3 py-1 text-xs font-medium transition whitespace-nowrap",
                    isSelected
                      ? "border-primary bg-primary text-primary-foreground"
                      : "bg-secondary/50 text-foreground hover:border-primary/40",
                  )}
                >
                  {g.dishName} ({g.recipes.length})
                </button>
              );
            })}
          </div>
        )}

        {busy ? (
          <div className="flex flex-col items-center justify-center gap-3 py-14 text-center">
            <Loader2 className="size-7 animate-spin text-primary" />
            <div className="text-sm font-medium text-foreground">
              Comparing {activeGroup?.recipes.length ?? 2} versions of{" "}
              <span className="text-primary">{activeGroup?.dishName}</span>…
            </div>
            <p className="text-xs text-muted-foreground">
              Analyzing ingredient deltas, prep speed, and cooking techniques
            </p>
          </div>
        ) : error ? (
          <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">
            {error}
          </div>
        ) : comparison ? (
          <div className="space-y-5">
            <div className="rounded-2xl border bg-sage-soft/50 p-4">
              <div className="flex items-start gap-2.5">
                <Sparkles className="mt-0.5 size-4 shrink-0 text-accent" />
                <div className="space-y-1 text-sm">
                  <div className="font-semibold text-foreground">{comparison.dishTopic}</div>
                  <p className="text-muted-foreground">{comparison.verdictSummary}</p>
                  {comparison.sharedCoreIngredients.length > 0 && (
                    <p className="pt-1 text-xs text-muted-foreground">
                      <strong className="text-foreground">Shared base:</strong>{" "}
                      {comparison.sharedCoreIngredients.join(" · ")}
                    </p>
                  )}
                </div>
              </div>
            </div>

            <div
              className={cn(
                "grid gap-4",
                comparison.versions.length === 2
                  ? "md:grid-cols-2"
                  : comparison.versions.length >= 3
                    ? "md:grid-cols-2 lg:grid-cols-3"
                    : "grid-cols-1",
              )}
            >
              {comparison.versions.map((ver) => {
                const fullRecipe = recipeById.get(ver.id);
                const creator = fullRecipe ? readCreator(fullRecipe) : null;
                return (
                  <div
                    key={ver.id}
                    className="flex flex-col justify-between rounded-2xl border bg-card p-4 shadow-card"
                  >
                    <div className="space-y-3">
                      {fullRecipe?.thumbnail_url && (
                        <div className="relative h-36 overflow-hidden rounded-xl bg-muted">
                          <img
                            src={fullRecipe.thumbnail_url}
                            alt={ver.title}
                            referrerPolicy="no-referrer"
                            className="size-full object-cover"
                          />
                          <PlatformBadge
                            platform={fullRecipe.platform}
                            className="absolute left-2.5 top-2.5"
                          />
                        </div>
                      )}

                      <div>
                        <h3 className="text-lg font-semibold leading-snug text-foreground">
                          {ver.title}
                        </h3>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <span className="inline-flex items-center gap-1 font-medium text-primary tabular-nums">
                            <Clock className="size-3.5" />
                            {ver.prepTimeLabel}
                          </span>
                          {creator && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>by {creator}</span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="space-y-2.5 border-t pt-3 text-xs">
                        <div>
                          <div className="font-semibold uppercase tracking-wider text-accent">
                            Key Ingredient Differences
                          </div>
                          <p className="mt-0.5 leading-relaxed text-foreground/90">
                            {ver.keyIngredientDifferences}
                          </p>
                        </div>

                        <div>
                          <div className="font-semibold uppercase tracking-wider text-accent">
                            Cooking Technique
                          </div>
                          <p className="mt-0.5 leading-relaxed text-foreground/90">
                            {ver.cookingTechnique}
                          </p>
                        </div>

                        <div>
                          <div className="font-semibold uppercase tracking-wider text-muted-foreground">
                            Effort &amp; Cleanup
                          </div>
                          <p className="mt-0.5 text-foreground/90">{ver.effortLevel}</p>
                        </div>

                        <div className="rounded-xl bg-terracotta-soft/45 px-3 py-2">
                          <div className="font-semibold text-primary">Best For</div>
                          <p className="mt-0.5 text-foreground">{ver.bestFor}</p>
                        </div>
                      </div>
                    </div>

                    <div className="mt-4 border-t pt-3">
                      <Button asChild size="sm" className="w-full rounded-full">
                        <Link
                          to="/recipes/$id"
                          params={{ id: ver.id }}
                          onClick={() => setOpen(false)}
                        >
                          <Utensils className="size-3.5" />
                          Cook This Version
                          <ExternalLink className="size-3" />
                        </Link>
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
