import { useMemo } from "react";
import { Link } from "@tanstack/react-router";
import { CalendarClock, ChefHat, Clock, RotateCw, ShoppingCart, Star } from "lucide-react";
import { toast } from "sonner";
import { buildCookingHistory } from "@/lib/power-features";
import type { Recipe } from "@/lib/recipes";
import { addRecipeToShoppingList } from "@/lib/shopping-list";
import { Button } from "@/components/ui/button";

function formatCookedDate(isoDate: string): string {
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return "Recently";
  return parsed.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function CookingHistoryView({
  recipes,
  onBrowseRecipes,
}: {
  recipes: Recipe[];
  onBrowseRecipes: () => void;
}) {
  const { timeline, makeAgainFavorites } = useMemo(() => buildCookingHistory(recipes), [recipes]);

  function handleQuickAddGrocery(recipe: Recipe) {
    if (recipe.recipe_ingredients.length === 0) {
      toast.info("This recipe has no extracted ingredients yet.");
      return;
    }
    const res = addRecipeToShoppingList(recipe);
    if (res.addedCount > 0) {
      toast.success(`Added ${res.addedCount} ingredients from "${recipe.title}"`);
    } else {
      toast.info(`"${recipe.title}" ingredients are already on your Shopping List`);
    }
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold sm:text-4xl">Cooking History &amp; Favorites</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Your personal timeline of cooked dishes, star ratings, and kitchen tweak notes.
          </p>
        </div>
        <span className="text-sm text-muted-foreground tabular-nums">
          {timeline.length} {timeline.length === 1 ? "dish cooked" : "dishes cooked"}
        </span>
      </div>

      {timeline.length === 0 ? (
        <div className="rounded-2xl border border-dashed bg-card p-12 text-center">
          <ChefHat className="mx-auto mb-3 size-8 text-muted-foreground/50" />
          <h2 className="text-xl font-semibold text-foreground">No cooked dishes logged yet</h2>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-muted-foreground">
            Open any recipe and tap &ldquo;Mark Cooked&rdquo; or rate it 1–5 stars to build your
            Cooking History and &ldquo;Make Again&rdquo; favorites.
          </p>
          <Button type="button" onClick={onBrowseRecipes} className="mt-5 rounded-full">
            Browse Recipes to Cook
          </Button>
        </div>
      ) : (
        <>
          {/* Make Again Favorites */}
          <section className="space-y-4">
            <div className="flex items-center justify-between border-b pb-2">
              <div className="flex items-center gap-2">
                <RotateCw className="size-4 text-primary" />
                <h2 className="text-xl font-semibold">Make Again Favorites</h2>
              </div>
              <span className="text-xs text-muted-foreground tabular-nums">
                Top-rated dishes ready for a repeat
              </span>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {makeAgainFavorites.map((entry) => (
                <div
                  key={entry.recipe.id}
                  className="flex flex-col justify-between rounded-2xl border bg-card p-4 shadow-card"
                >
                  <div className="flex items-start gap-3">
                    {entry.recipe.thumbnail_url ? (
                      <img
                        src={entry.recipe.thumbnail_url}
                        alt={entry.recipe.title}
                        referrerPolicy="no-referrer"
                        className="size-16 shrink-0 rounded-xl object-cover"
                      />
                    ) : (
                      <div className="grid size-16 shrink-0 place-items-center rounded-xl bg-secondary font-display text-lg text-muted-foreground">
                        {entry.recipe.title.slice(0, 1).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="truncate font-medium uppercase tracking-wider text-accent">
                          {entry.recipe.cuisine[0] ?? entry.recipe.platform}
                        </span>
                        {entry.rating != null && entry.rating > 0 && (
                          <span className="inline-flex shrink-0 items-center gap-0.5 font-semibold text-foreground tabular-nums">
                            <Star className="size-3.5 fill-primary text-primary" />
                            {entry.rating}/5
                          </span>
                        )}
                      </div>
                      <Link
                        to="/recipes/$id"
                        params={{ id: entry.recipe.id }}
                        className="line-clamp-2 text-base font-semibold leading-snug text-foreground hover:text-primary"
                      >
                        {entry.recipe.title}
                      </Link>
                      {entry.recipe.prep_time_minutes != null && (
                        <div className="flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
                          <Clock className="size-3" />
                          {entry.recipe.prep_time_minutes} min
                        </div>
                      )}
                    </div>
                  </div>

                  {entry.notes && (
                    <p className="mt-3 line-clamp-2 rounded-lg bg-secondary/45 px-2.5 py-1.5 text-xs italic text-muted-foreground">
                      &ldquo;{entry.notes}&rdquo;
                    </p>
                  )}

                  <div className="mt-4 flex items-center gap-2 border-t pt-3">
                    <Button asChild size="sm" className="flex-1 rounded-full whitespace-nowrap">
                      <Link to="/recipes/$id" params={{ id: entry.recipe.id }}>
                        Cook Again
                      </Link>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => handleQuickAddGrocery(entry.recipe)}
                      className="rounded-full whitespace-nowrap"
                      title="Add missing ingredients to Shopping List"
                    >
                      <ShoppingCart className="size-3.5" />
                      Grocery List
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Chronological Cooking Timeline */}
          <section className="space-y-4">
            <div className="flex items-center gap-2 border-b pb-2">
              <CalendarClock className="size-4 text-accent" />
              <h2 className="text-xl font-semibold">Recent Cooking Timeline</h2>
            </div>

            <div className="divide-y rounded-2xl border bg-card shadow-card">
              {timeline.map((entry) => (
                <div
                  key={entry.recipe.id}
                  className="flex flex-wrap items-center justify-between gap-4 p-4"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <div className="w-24 shrink-0 pt-0.5 text-xs font-medium text-muted-foreground tabular-nums">
                      {formatCookedDate(entry.cookedAt)}
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <Link
                          to="/recipes/$id"
                          params={{ id: entry.recipe.id }}
                          className="text-base font-semibold text-foreground hover:text-primary"
                        >
                          {entry.recipe.title}
                        </Link>
                        {entry.rating != null && entry.rating > 0 && (
                          <span className="inline-flex items-center gap-0.5 text-xs font-semibold text-primary tabular-nums">
                            <Star className="size-3.5 fill-primary text-primary" />
                            {entry.rating}/5
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {entry.recipe.cuisine.join(" · ") || entry.recipe.platform}
                        {entry.recipe.prep_time_minutes != null
                          ? ` · ${entry.recipe.prep_time_minutes} min`
                          : ""}
                      </div>
                      {entry.notes && (
                        <p className="text-xs italic text-muted-foreground">
                          Note: &ldquo;{entry.notes}&rdquo;
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => handleQuickAddGrocery(entry.recipe)}
                      className="rounded-full text-xs whitespace-nowrap"
                    >
                      <ShoppingCart className="size-3.5" />
                      Add Ingredients
                    </Button>
                    <Button
                      asChild
                      variant="outline"
                      size="sm"
                      className="rounded-full text-xs whitespace-nowrap"
                    >
                      <Link to="/recipes/$id" params={{ id: entry.recipe.id }}>
                        Cook Again →
                      </Link>
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
