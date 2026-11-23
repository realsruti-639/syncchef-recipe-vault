import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowRight, Clock, Dices, RefreshCw, ShoppingCart } from "lucide-react";
import { toast } from "sonner";
import type { Recipe } from "@/lib/recipes";
import { filterRecipesForRandomizer, type RandomizerMood } from "@/lib/power-features";
import { addRecipeToShoppingList } from "@/lib/shopping-list";
import { PlatformBadge } from "@/components/PlatformBadge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

const MOODS: Array<{ id: RandomizerMood; label: string }> = [
  { id: "any", label: "Surprise Me" },
  { id: "quick", label: "Quick (< 20m)" },
  { id: "savory", label: "Savory & Hearty" },
  { id: "spicy", label: "Spicy" },
  { id: "vegetarian", label: "Vegetarian" },
  { id: "sweet", label: "Sweet Treat" },
];

export function PickForMeDialog({ recipes }: { recipes: Recipe[] }) {
  const [open, setOpen] = useState(false);
  const [mood, setMood] = useState<RandomizerMood>("any");
  const [cuisine, setCuisine] = useState("all");
  const [picked, setPicked] = useState<Recipe | null>(null);

  const cuisines = useMemo(() => {
    const set = new Set<string>();
    for (const r of recipes) {
      for (const c of r.cuisine) {
        if (c.trim()) set.add(c.trim());
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [recipes]);

  const candidates = useMemo(
    () => filterRecipesForRandomizer(recipes, { mood, cuisine }),
    [recipes, mood, cuisine],
  );

  function spin(nextMood = mood, nextCuisine = cuisine) {
    const pool = filterRecipesForRandomizer(recipes, {
      mood: nextMood,
      cuisine: nextCuisine,
    });
    if (pool.length === 0) {
      setPicked(null);
      return;
    }
    if (pool.length === 1) {
      setPicked(pool[0] ?? null);
      return;
    }
    const filtered = picked ? pool.filter((r) => r.id !== picked.id) : pool;
    const choice = filtered[Math.floor(Math.random() * filtered.length)] ?? pool[0] ?? null;
    setPicked(choice);
  }

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (next && !picked && candidates.length > 0) {
      spin();
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0 gap-1.5 rounded-full bg-card whitespace-nowrap"
        >
          <Dices className="size-4 text-primary" />
          <span>Pick Tonight&apos;s Meal</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="font-display text-2xl">Pick Tonight&apos;s Meal</DialogTitle>
          <DialogDescription>
            Choose a quick mood or cuisine filter and let SyncChef pick from your vault.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              Mood &amp; Style
            </div>
            <div className="flex flex-wrap gap-1.5">
              {MOODS.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    setMood(m.id);
                    spin(m.id, cuisine);
                  }}
                  className={cn(
                    "rounded-full border px-3 py-1.5 text-xs font-medium transition whitespace-nowrap",
                    mood === m.id
                      ? "border-foreground bg-foreground text-background"
                      : "bg-card text-muted-foreground hover:text-foreground",
                  )}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {cuisines.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Cuisine
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setCuisine("all");
                    spin(mood, "all");
                  }}
                  className={cn(
                    "rounded-full border px-3 py-1 text-xs font-medium transition whitespace-nowrap",
                    cuisine === "all"
                      ? "border-primary bg-terracotta-soft text-primary"
                      : "bg-card text-muted-foreground hover:text-foreground",
                  )}
                >
                  Any Cuisine
                </button>
                {cuisines.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => {
                      setCuisine(c);
                      spin(mood, c);
                    }}
                    className={cn(
                      "rounded-full border px-3 py-1 text-xs font-medium transition whitespace-nowrap",
                      cuisine === c
                        ? "border-primary bg-terracotta-soft text-primary"
                        : "bg-card text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {c}
                  </button>
                ))}
              </div>
            </div>
          )}

          {candidates.length === 0 ? (
            <div className="rounded-2xl border border-dashed bg-secondary/40 p-6 text-center text-sm text-muted-foreground">
              No recipes in your vault match that combination yet. Try loosening a filter!
            </div>
          ) : picked ? (
            <div className="overflow-hidden rounded-2xl border bg-card shadow-card">
              <div className="relative aspect-[16/9] overflow-hidden bg-muted">
                {picked.thumbnail_url ? (
                  <img
                    src={picked.thumbnail_url}
                    alt={picked.title}
                    className="size-full object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <div className="grid size-full place-items-center font-display text-4xl text-muted-foreground">
                    🍳
                  </div>
                )}
                <PlatformBadge platform={picked.platform} className="absolute left-3 top-3" />
              </div>
              <div className="space-y-3 p-4">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium uppercase tracking-wider text-accent">
                    {picked.cuisine.join(" · ") || "Chef Pick"}
                  </span>
                  {picked.prep_time_minutes != null && (
                    <span className="flex items-center gap-1 text-muted-foreground tabular-nums">
                      <Clock className="size-3.5" />
                      {picked.prep_time_minutes} min
                    </span>
                  )}
                </div>
                <h3 className="text-xl font-semibold leading-snug">{picked.title}</h3>
                {picked.flavor_profile && (
                  <p className="text-sm italic text-muted-foreground">{picked.flavor_profile}</p>
                )}
                {picked.recipe_ingredients.length > 0 && (
                  <p className="text-xs text-muted-foreground">
                    Key ingredients:{" "}
                    {picked.recipe_ingredients
                      .slice(0, 5)
                      .map((i) => i.canonical_name)
                      .join(", ")}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-2">
                  <Button asChild className="flex-1 rounded-full">
                    <Link
                      to="/recipes/$id"
                      params={{ id: picked.id }}
                      onClick={() => setOpen(false)}
                    >
                      Cook This Recipe <ArrowRight className="size-4" />
                    </Link>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="rounded-full"
                    onClick={() => {
                      const res = addRecipeToShoppingList(picked);
                      if (res.addedCount > 0) {
                        toast.success(`Added ${res.addedCount} ingredients to Shopping List`);
                      } else {
                        toast.info("All ingredients are already on your Shopping List");
                      }
                    }}
                  >
                    <ShoppingCart className="size-3.5" />
                    Grocery List
                  </Button>
                </div>
              </div>
            </div>
          ) : null}

          <div className="flex items-center justify-between border-t pt-3">
            <span className="text-xs text-muted-foreground tabular-nums">
              {candidates.length} matching {candidates.length === 1 ? "recipe" : "recipes"}
            </span>
            <Button
              type="button"
              variant="secondary"
              disabled={candidates.length === 0}
              onClick={() => spin()}
              className="rounded-full"
            >
              <RefreshCw className="size-4" />
              Spin Again
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
