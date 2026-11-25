import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { CalendarDays, Clock, Plus, Search, ShoppingCart, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import type { Recipe } from "@/lib/recipes";
import {
  MEAL_PLAN_DAYS,
  sendMealPlanToShoppingList,
  useMealPlan,
  type MealPlanDay,
  type MealPlanSlot,
} from "@/lib/meal-plan";
import { getUniqueRecipesFromIds } from "@/lib/power-features";
import { MasterPrepBlueprintDialog } from "@/components/MasterPrepBlueprintDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export function MealPlannerView({ recipes }: { recipes: Recipe[] }) {
  const { plan, plannedCount, assignMeal, clearSlot, clearWeek } = useMealPlan();
  const [pickerTarget, setPickerTarget] = useState<{
    day: MealPlanDay;
    slot: MealPlanSlot;
  } | null>(null);
  const [search, setSearch] = useState("");

  const plannedRecipes = useMemo(() => {
    const ids: string[] = [];
    for (const day of MEAL_PLAN_DAYS) {
      if (plan[day].lunch?.recipeId) ids.push(plan[day].lunch.recipeId);
      if (plan[day].dinner?.recipeId) ids.push(plan[day].dinner.recipeId);
    }
    return getUniqueRecipesFromIds(recipes, ids);
  }, [plan, recipes]);

  const filteredRecipes = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return recipes;
    return recipes.filter(
      (r) =>
        r.title.toLowerCase().includes(q) ||
        r.cuisine.some((c) => c.toLowerCase().includes(q)) ||
        r.recipe_ingredients.some((i) => i.canonical_name.toLowerCase().includes(q)),
    );
  }, [recipes, search]);

  function handleSendWeekToGrocery() {
    const res = sendMealPlanToShoppingList(plan, recipes);
    if (res.mealsSent === 0) {
      toast.info("Assign at least one recipe to your week first.");
      return;
    }
    if (res.ingredientsAdded > 0) {
      toast.success(
        `Sent ${res.mealsSent} planned meal${res.mealsSent === 1 ? "" : "s"} (${res.ingredientsAdded} ingredients) to Shopping List!`,
      );
    } else {
      toast.info("All ingredients for this week's meals are already on your Shopping List.");
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold sm:text-4xl">Weekly Meal Planner</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Plan Lunch &amp; Dinner for Mon–Sun, then batch-send the whole week to your Shopping
            List or generate a Smart Prep Blueprint.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 text-xs font-medium text-muted-foreground tabular-nums">
            {plannedCount}/14 slots planned
          </span>
          {plannedCount > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                clearWeek();
                toast.success("Cleared weekly meal plan");
              }}
              className="rounded-full text-xs text-muted-foreground"
            >
              <Trash2 className="size-3.5" />
              Clear Week
            </Button>
          )}
          <MasterPrepBlueprintDialog
            recipes={plannedRecipes}
            sourceLabel="Weekly Meal Plan"
            emptyHint="Assign at least one recipe to your Weekly Meal Plan first."
            size="default"
          />
          <Button
            type="button"
            disabled={plannedCount === 0}
            onClick={handleSendWeekToGrocery}
            className="rounded-full"
          >
            <ShoppingCart className="size-4" />
            Send Week to Shopping List
          </Button>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
        {MEAL_PLAN_DAYS.map((day) => (
          <section key={day} className="flex flex-col rounded-2xl border bg-card p-3.5 shadow-card">
            <header className="mb-3 flex items-center justify-between border-b pb-2">
              <span className="font-display text-lg font-semibold">{day}</span>
              <CalendarDays className="size-3.5 text-muted-foreground" />
            </header>

            <div className="flex flex-1 flex-col gap-3">
              {(["lunch", "dinner"] as const).map((slot) => {
                const entry = plan[day][slot];
                const slotLabel = slot === "lunch" ? "Lunch" : "Dinner";
                return (
                  <div key={slot} className="space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      {slotLabel}
                    </div>
                    {entry ? (
                      <div className="group relative overflow-hidden rounded-xl border bg-secondary/40 p-2 transition hover:border-primary/40">
                        <button
                          type="button"
                          onClick={() => clearSlot(day, slot)}
                          className="absolute right-1.5 top-1.5 z-10 grid size-6 place-items-center rounded-full bg-card/90 text-muted-foreground opacity-80 shadow-sm transition hover:text-destructive group-hover:opacity-100"
                          aria-label={`Remove ${entry.recipeTitle} from ${day} ${slotLabel}`}
                        >
                          <X className="size-3.5" />
                        </button>
                        <Link
                          to="/recipes/$id"
                          params={{ id: entry.recipeId }}
                          className="block space-y-1.5"
                        >
                          {entry.thumbnailUrl && (
                            <img
                              src={entry.thumbnailUrl}
                              alt={entry.recipeTitle}
                              referrerPolicy="no-referrer"
                              className="h-20 w-full rounded-lg object-cover"
                            />
                          )}
                          <div className="line-clamp-2 pr-4 text-xs font-semibold leading-snug text-foreground group-hover:text-primary">
                            {entry.recipeTitle}
                          </div>
                          {entry.prepTimeMinutes != null && (
                            <div className="flex items-center gap-1 text-[11px] text-muted-foreground tabular-nums">
                              <Clock className="size-3" />
                              {entry.prepTimeMinutes}m
                            </div>
                          )}
                        </Link>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setSearch("");
                          setPickerTarget({ day, slot });
                        }}
                        className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed bg-background/60 px-2.5 py-5 text-xs font-medium text-muted-foreground transition hover:border-primary hover:bg-terracotta-soft/40 hover:text-primary"
                      >
                        <Plus className="size-3.5" />
                        Add {slotLabel}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>

      <Dialog open={pickerTarget !== null} onOpenChange={(open) => !open && setPickerTarget(null)}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="font-display text-2xl">
              {pickerTarget
                ? `Assign ${pickerTarget.day} ${pickerTarget.slot === "lunch" ? "Lunch" : "Dinner"}`
                : "Choose Recipe"}
            </DialogTitle>
            <DialogDescription>
              Pick any saved recipe from your vault for this meal slot.
            </DialogDescription>
          </DialogHeader>

          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search recipes by title, cuisine, or ingredient…"
              className="pl-9"
              autoFocus
            />
          </div>

          <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
            {filteredRecipes.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                No recipes match &ldquo;{search}&rdquo;.
              </p>
            ) : (
              filteredRecipes.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => {
                    if (!pickerTarget) return;
                    assignMeal(pickerTarget.day, pickerTarget.slot, r);
                    toast.success(
                      `Scheduled "${r.title}" for ${pickerTarget.day} ${pickerTarget.slot === "lunch" ? "Lunch" : "Dinner"}`,
                    );
                    setPickerTarget(null);
                  }}
                  className="flex w-full items-center gap-3 rounded-xl border bg-card p-2.5 text-left transition hover:border-primary hover:bg-terracotta-soft/40"
                >
                  {r.thumbnail_url ? (
                    <img
                      src={r.thumbnail_url}
                      alt={r.title}
                      referrerPolicy="no-referrer"
                      className="size-12 shrink-0 rounded-lg object-cover"
                    />
                  ) : (
                    <div className="grid size-12 shrink-0 place-items-center rounded-lg bg-secondary font-display text-lg text-muted-foreground">
                      {r.title.slice(0, 1).toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold">{r.title}</div>
                    <div className="truncate text-xs text-muted-foreground">
                      {r.cuisine.join(" · ") || r.platform}
                      {r.prep_time_minutes != null ? ` · ${r.prep_time_minutes} min` : ""}
                    </div>
                  </div>
                  <Plus className="size-4 shrink-0 text-primary" />
                </button>
              ))
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
