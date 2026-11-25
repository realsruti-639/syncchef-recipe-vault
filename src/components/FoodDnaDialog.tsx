import { useMemo, useState } from "react";
import { BarChart3, CheckCircle2, Flame, Sparkles, Utensils } from "lucide-react";
import { computeFoodDnaStats } from "@/lib/power-features";
import type { Recipe } from "@/lib/recipes";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

export function FoodDnaDialog({ recipes }: { recipes: Recipe[] }) {
  const [open, setOpen] = useState(false);
  const stats = useMemo(() => computeFoodDnaStats(recipes), [recipes]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-9 shrink-0 rounded-full bg-card px-3 text-xs font-semibold whitespace-nowrap"
          title="View personal Food DNA vault insights"
        >
          <span aria-hidden="true">📊</span>
          <span>Food DNA</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-display text-2xl">
            <BarChart3 className="size-5 text-primary" />
            My Food DNA
          </DialogTitle>
          <DialogDescription>
            Your personal culinary fingerprint across{" "}
            <strong className="font-semibold text-foreground tabular-nums">
              {stats.totalRecipes}
            </strong>{" "}
            saved {stats.totalRecipes === 1 ? "recipe" : "recipes"}.
          </DialogDescription>
        </DialogHeader>

        {stats.totalRecipes === 0 ? (
          <div className="rounded-2xl border border-dashed bg-secondary/25 p-8 text-center text-sm text-muted-foreground">
            Import a few recipes first to unlock your personal Food DNA breakdown.
          </div>
        ) : (
          <div className="space-y-5">
            {/* Cooked vs Saved Progress */}
            <section className="rounded-2xl border bg-card p-4 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <CheckCircle2 className="size-4 text-accent" />
                  Cooked vs. Saved Progress
                </div>
                <span className="text-xs font-semibold text-accent tabular-nums">
                  {stats.cookedCount} of {stats.totalRecipes} cooked ({stats.cookedPct}%)
                </span>
              </div>
              <div className="mt-2.5 h-3 w-full overflow-hidden rounded-full bg-secondary">
                <div
                  className="h-full rounded-full bg-accent transition-all duration-500"
                  style={{ width: `${stats.cookedPct}%` }}
                />
              </div>
              <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground tabular-nums">
                <span>{stats.cookedCount} Cooked in kitchen</span>
                <span>{stats.savedOnlyCount} Queued to try</span>
              </div>
            </section>

            {/* Sweet vs Savory Ratio + Platform Split */}
            <div className="grid gap-4 sm:grid-cols-2">
              <section className="rounded-2xl border bg-card p-4 shadow-sm">
                <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <Flame className="size-4 text-primary" />
                  Sweet vs. Savory Ratio
                </div>
                <div className="mt-3 flex h-3.5 w-full overflow-hidden rounded-full bg-secondary">
                  <div
                    className="h-full bg-accent transition-all"
                    style={{ width: `${stats.savoryPct}%` }}
                    title={`Savory & Meals: ${stats.savoryPct}%`}
                  />
                  <div
                    className="h-full bg-primary transition-all"
                    style={{ width: `${stats.sweetPct}%` }}
                    title={`Sweet & Desserts: ${stats.sweetPct}%`}
                  />
                </div>
                <div className="mt-2.5 flex items-center justify-between text-xs tabular-nums">
                  <span className="font-medium text-accent">
                    Savory &amp; Meals: {stats.savoryPct}% ({stats.savoryCount})
                  </span>
                  <span className="font-medium text-primary">
                    Sweet: {stats.sweetPct}% ({stats.sweetCount})
                  </span>
                </div>
              </section>

              <section className="rounded-2xl border bg-card p-4 shadow-sm">
                <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <Sparkles className="size-4 text-primary" />
                  Platform Split
                </div>
                <div className="mt-3 space-y-2">
                  {stats.platformSplit.map((p) => (
                    <div key={p.platform} className="space-y-1 text-xs">
                      <div className="flex items-center justify-between tabular-nums">
                        <span className="font-medium text-foreground">{p.label}</span>
                        <span className="text-muted-foreground">
                          {p.count} ({p.pct}%)
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                        <div
                          className="h-full rounded-full bg-primary/85 transition-all"
                          style={{ width: `${p.pct}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            </div>

            {/* Top Cuisines % Bars */}
            <section className="rounded-2xl border bg-card p-4 shadow-sm">
              <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-foreground">
                <Utensils className="size-4 text-primary" />
                Top Cuisines Breakdown
              </div>
              {stats.topCuisines.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No cuisine tags detected yet across saved recipes.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {stats.topCuisines.map((c) => (
                    <div key={c.name} className="space-y-1 text-xs">
                      <div className="flex items-center justify-between tabular-nums">
                        <span className="font-medium text-foreground">{c.name}</span>
                        <span className="text-muted-foreground">
                          {c.count} {c.count === 1 ? "dish" : "dishes"} · {c.pct}%
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-secondary">
                        <div
                          className="h-full rounded-full bg-primary transition-all"
                          style={{ width: `${Math.max(4, c.pct)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Most Frequent Ingredients */}
            <section className="rounded-2xl border bg-card p-4 shadow-sm">
              <div className="mb-2.5 text-sm font-semibold text-foreground">
                Most Frequent Vault Ingredients
              </div>
              {stats.topIngredients.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  Ingredients will populate here as recipes are extracted.
                </p>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2">
                  {stats.topIngredients.map((ing, idx) => (
                    <div
                      key={ing.name}
                      className="flex items-center justify-between rounded-xl border bg-secondary/30 px-3 py-2 text-xs"
                    >
                      <span className="font-medium text-foreground">
                        <span className="mr-1.5 text-muted-foreground tabular-nums">
                          #{idx + 1}
                        </span>
                        {ing.name}
                      </span>
                      <span className="font-semibold text-primary tabular-nums">
                        {ing.count} {ing.count === 1 ? "recipe" : "recipes"}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
