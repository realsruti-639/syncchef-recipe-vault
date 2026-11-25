import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  Check,
  ExternalLink,
  Loader2,
  Printer,
  ShoppingCart,
  Sparkles,
  Users,
  UtensilsCrossed,
} from "lucide-react";
import { toast } from "sonner";
import type { Recipe } from "@/lib/recipes";
import { getRecipeCreatorName, getResolvedRecipeMeta } from "@/lib/companion-meta";
import { scaleIngredientText } from "@/lib/power-features";
import { addFeastMenuToShoppingList } from "@/lib/shopping-list";
import { planFeastMenuFn } from "@/lib/sync-server-fns";
import type { FeastPlanResult } from "@/lib/extractor.server";
import { PrintableCookbookModal } from "@/components/PrintableCookbookModal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

const GUEST_PRESETS = [2, 4, 6, 8, 12] as const;
const VIBE_PRESETS = [
  "Friday street-food & dessert night",
  "Cozy comforting dinner party",
  "Quick spicy crowd-pleasers",
  "High-protein Sunday brunch",
] as const;

export function FeastPlannerDialog({ recipes }: { recipes: Recipe[] }) {
  const [open, setOpen] = useState(false);
  const [guestCount, setGuestCount] = useState(4);
  const [vibe, setVibe] = useState("Friday street-food & dessert night");
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<FeastPlanResult | null>(null);
  const [multipliers, setMultipliers] = useState<Record<string, number>>({});
  const [addedToCart, setAddedToCart] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);

  const recipeById = useMemo(() => new Map(recipes.map((r) => [r.id, r])), [recipes]);

  async function handlePlanFeast(e: React.FormEvent) {
    e.preventDefault();
    if (recipes.length === 0) {
      toast.info("Save a few recipes in your vault first so SyncChef can plan your feast.");
      return;
    }

    setBusy(true);
    setAddedToCart(false);
    try {
      const summaries = recipes.slice(0, 450).map((r) => {
        const meta = getResolvedRecipeMeta(r);
        return {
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
          servings: meta.nutrition?.servings ?? null,
        };
      });

      const res = await planFeastMenuFn({
        data: {
          guestCount: Math.max(1, Math.min(30, guestCount)),
          vibe: vibe.trim() || "Balanced dinner night",
          recipes: summaries,
        },
      });

      const nextMults: Record<string, number> = {};
      for (const c of res.courses) {
        nextMults[c.recipeId] = c.recommendedMultiplier;
      }
      setMultipliers(nextMults);
      setPlan(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not generate feast menu.");
    } finally {
      setBusy(false);
    }
  }

  const resolvedCourses = useMemo(() => {
    if (!plan) return [];
    return plan.courses
      .map((c) => {
        const recipe = recipeById.get(c.recipeId);
        if (!recipe) return null;
        return {
          ...c,
          recipe,
          multiplier: multipliers[c.recipeId] ?? c.recommendedMultiplier,
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
  }, [plan, recipeById, multipliers]);

  function handleSendAllToShoppingList() {
    if (resolvedCourses.length === 0) return;
    const res = addFeastMenuToShoppingList(
      resolvedCourses.map((c) => ({ recipe: c.recipe, multiplier: c.multiplier })),
    );
    setAddedToCart(true);
    if (res.addedCount > 0 || res.updatedCount > 0) {
      toast.success(
        `Sent ${res.recipeCount} scaled courses (${res.addedCount} added, ${res.updatedCount} updated) to Shopping List!`,
      );
    } else {
      toast.info("All scaled feast ingredients are already in your Shopping List.");
    }
  }

  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0 rounded-full border-accent/35 bg-sage-soft/55 text-accent hover:bg-sage-soft whitespace-nowrap"
          >
            <UtensilsCrossed className="size-3.5" />
            <span>🍽️ Feast Planner</span>
          </Button>
        </DialogTrigger>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle className="font-display text-2xl">
              🍽️ Feast &amp; Hosting Menu Builder
            </DialogTitle>
            <DialogDescription>
              Pick your guest count and vibe — Gemini curates a balanced multi-course menu strictly
              from your saved vault and scales every ingredient.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handlePlanFeast} className="space-y-4 rounded-2xl border bg-card p-4">
            <div className="grid gap-4 sm:grid-cols-[180px_1fr]">
              <div className="space-y-2">
                <Label htmlFor="feast-guests" className="flex items-center gap-1.5 text-xs">
                  <Users className="size-3.5 text-primary" />
                  Guest Count
                </Label>
                <Input
                  id="feast-guests"
                  type="number"
                  min={1}
                  max={30}
                  value={guestCount}
                  onChange={(e) => setGuestCount(Math.max(1, Number(e.target.value) || 1))}
                  className="h-9 tabular-nums"
                />
                <div className="flex flex-wrap gap-1">
                  {GUEST_PRESETS.map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setGuestCount(n)}
                      className={cn(
                        "rounded-full border px-2 py-0.5 text-[11px] font-medium tabular-nums transition",
                        guestCount === n
                          ? "border-primary bg-primary text-primary-foreground"
                          : "bg-secondary/50 text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="feast-vibe" className="text-xs">
                  Menu Vibe &amp; Occasion
                </Label>
                <Input
                  id="feast-vibe"
                  value={vibe}
                  onChange={(e) => setVibe(e.target.value)}
                  placeholder="e.g. 4 guests, Friday street-food & dessert night"
                  className="h-9"
                />
                <div className="flex flex-wrap gap-1.5">
                  {VIBE_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setVibe(preset)}
                      className="rounded-full border bg-secondary/45 px-2.5 py-0.5 text-[11px] text-muted-foreground transition hover:border-primary/40 hover:text-foreground"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <Button
              type="submit"
              disabled={busy || recipes.length === 0}
              className="w-full rounded-full"
            >
              {busy ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  Curating feast menu from your {recipes.length} saved recipes…
                </>
              ) : (
                <>
                  <Sparkles className="size-4" />
                  Curate {guestCount}-Guest Feast Menu
                </>
              )}
            </Button>
          </form>

          {plan && (
            <div className="space-y-4">
              <div className="rounded-2xl border bg-terracotta-soft/45 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold uppercase tracking-wider text-primary">
                      Curated for {guestCount} Guests
                    </div>
                    <h3 className="mt-0.5 font-display text-xl font-semibold text-foreground">
                      {plan.menuTitle}
                    </h3>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {plan.hostNotes}
                    </p>
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleSendAllToShoppingList}
                    disabled={resolvedCourses.length === 0}
                    className="rounded-full"
                  >
                    {addedToCart ? (
                      <>
                        <Check className="size-3.5" />
                        Added All Courses to Shopping List
                      </>
                    ) : (
                      <>
                        <ShoppingCart className="size-3.5" />
                        Send Entire Feast to Shopping List
                      </>
                    )}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setPrintOpen(true)}
                    disabled={resolvedCourses.length === 0}
                    className="rounded-full bg-card"
                  >
                    <Printer className="size-3.5" />
                    Print Feast Cookbook
                  </Button>
                </div>
              </div>

              {resolvedCourses.length === 0 ? (
                <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
                  No matching saved recipes were returned for this vibe. Try a broader prompt!
                </p>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  {resolvedCourses.map((item) => {
                    const creator = getRecipeCreatorName(item.recipe);
                    const previewIngs = item.recipe.recipe_ingredients.slice(0, 4);
                    return (
                      <div
                        key={item.recipe.id}
                        className="flex flex-col justify-between rounded-2xl border bg-card p-4 shadow-card"
                      >
                        <div className="space-y-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-semibold uppercase tracking-wider text-accent">
                              {item.course}
                            </span>
                            <div className="flex items-center gap-1 rounded-lg bg-secondary/70 p-0.5 text-[11px] font-semibold tabular-nums">
                              {[1, 2, 3, 4].map((factor) => (
                                <button
                                  key={factor}
                                  type="button"
                                  onClick={() =>
                                    setMultipliers((prev) => ({
                                      ...prev,
                                      [item.recipe.id]: factor,
                                    }))
                                  }
                                  className={cn(
                                    "rounded px-1.5 py-0.5 transition",
                                    item.multiplier === factor
                                      ? "bg-card text-primary shadow-sm"
                                      : "text-muted-foreground hover:text-foreground",
                                  )}
                                >
                                  {factor}x
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="flex items-start gap-3">
                            {item.recipe.thumbnail_url && (
                              <img
                                src={item.recipe.thumbnail_url}
                                alt={item.recipe.title}
                                referrerPolicy="no-referrer"
                                className="size-14 shrink-0 rounded-xl object-cover"
                              />
                            )}
                            <div className="min-w-0">
                              <Link
                                to="/recipes/$id"
                                params={{ id: item.recipe.id }}
                                onClick={() => setOpen(false)}
                                className="inline-flex items-center gap-1 font-semibold leading-snug text-foreground hover:text-primary"
                              >
                                <span className="line-clamp-2">{item.recipe.title}</span>
                                <ExternalLink className="size-3 shrink-0" />
                              </Link>
                              {creator && (
                                <div className="text-[11px] text-muted-foreground">
                                  by {creator}
                                </div>
                              )}
                            </div>
                          </div>

                          <p className="text-xs leading-relaxed text-muted-foreground">
                            {item.whyItFits}
                          </p>

                          {previewIngs.length > 0 && (
                            <div className="border-t pt-2">
                              <div className="mb-1 text-[11px] font-semibold text-foreground tabular-nums">
                                Scaled Ingredients ({item.multiplier}x):
                              </div>
                              <ul className="space-y-0.5 text-xs text-muted-foreground">
                                {previewIngs.map((ing) => (
                                  <li key={ing.id} className="truncate">
                                    • {scaleIngredientText(ing.display_text, item.multiplier)}
                                  </li>
                                ))}
                                {item.recipe.recipe_ingredients.length > 4 && (
                                  <li className="text-[11px] italic">
                                    +{item.recipe.recipe_ingredients.length - 4} more ingredients
                                  </li>
                                )}
                              </ul>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      <PrintableCookbookModal
        open={printOpen}
        onOpenChange={setPrintOpen}
        title={plan?.menuTitle ?? "Feast Menu Cookbook"}
        subtitle={`${guestCount} Guests · ${vibe}`}
        recipes={resolvedCourses.map((c) => c.recipe)}
      />
    </>
  );
}
