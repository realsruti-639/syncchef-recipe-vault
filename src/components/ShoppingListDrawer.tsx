import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Eye, EyeOff, ShoppingCart, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { getUniqueRecipesFromIds } from "@/lib/power-features";
import { recipesQuery } from "@/lib/recipes";
import { GROCERY_CATEGORIES, useShoppingList } from "@/lib/shopping-list";
import { MasterPrepBlueprintDialog } from "@/components/MasterPrepBlueprintDialog";
import { PantryStaplesDialog } from "@/components/PantryStaplesDialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

export function ShoppingListDrawer() {
  const {
    items,
    visibleItems,
    stapleItemIds,
    hiddenStaplesCount,
    hideInGrocery,
    setHideStaplesInGrocery,
    grouped,
    uncheckedCount,
    checkedCount,
    toggleItem,
    removeItem,
    clearChecked,
  } = useShoppingList();
  const { data: vaultRecipes = [] } = useQuery(recipesQuery);

  const shoppingRecipes = useMemo(
    () =>
      getUniqueRecipesFromIds(
        vaultRecipes,
        (visibleItems.length > 0 ? visibleItems : items).map((item) => item.recipeId),
      ),
    [items, vaultRecipes, visibleItems],
  );

  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="relative shrink-0 gap-1.5 rounded-full bg-card whitespace-nowrap"
          aria-label="Open Shopping List"
        >
          <ShoppingCart className="size-4 text-primary" />
          <span className="hidden md:inline">Shopping List</span>
          {uncheckedCount > 0 && (
            <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-primary px-1.5 py-0.5 text-[11px] font-semibold leading-none text-primary-foreground tabular-nums">
              {uncheckedCount}
            </span>
          )}
        </Button>
      </SheetTrigger>
      <SheetContent className="flex w-full flex-col sm:max-w-md">
        <SheetHeader className="border-b pb-4">
          <div className="flex items-center justify-between pr-6">
            <SheetTitle className="font-display text-2xl">Shopping List</SheetTitle>
            <span className="text-xs font-medium text-muted-foreground tabular-nums">
              {uncheckedCount} to buy{checkedCount > 0 ? ` · ${checkedCount} checked` : ""}
            </span>
          </div>
          <SheetDescription>
            Ingredients grouped by aisle, automatically excluding your stocked pantry staples.
          </SheetDescription>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <button
              type="button"
              onClick={() => setHideStaplesInGrocery(!hideInGrocery)}
              className="inline-flex items-center gap-1.5 rounded-full border bg-secondary/50 px-3 py-1 text-xs font-medium text-foreground transition hover:border-primary/40 whitespace-nowrap"
            >
              {hideInGrocery ? (
                <>
                  <EyeOff className="size-3.5 text-accent" />
                  <span>
                    Hiding {hiddenStaplesCount} Pantry{" "}
                    {hiddenStaplesCount === 1 ? "Staple" : "Staples"}
                  </span>
                </>
              ) : (
                <>
                  <Eye className="size-3.5 text-primary" />
                  <span>Showing All ({hiddenStaplesCount} in Pantry)</span>
                </>
              )}
            </button>
            <PantryStaplesDialog />
          </div>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto py-4">
          {items.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center rounded-2xl border border-dashed p-8 text-center text-muted-foreground">
              <ShoppingCart className="mb-3 size-8 opacity-40" />
              <p className="text-sm font-medium text-foreground">Your grocery list is empty</p>
              <p className="mt-1 text-xs">
                Tap &ldquo;+ Add to Grocery List&rdquo; on any recipe card or detail page.
              </p>
            </div>
          ) : visibleItems.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center rounded-2xl border border-dashed p-8 text-center text-muted-foreground">
              <p className="text-sm font-medium text-foreground">
                Every item is already in My Pantry Staples
              </p>
              <p className="mt-1 text-xs">
                {hiddenStaplesCount} {hiddenStaplesCount === 1 ? "item is" : "items are"} hidden
                because you keep them stocked.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setHideStaplesInGrocery(false)}
                className="mt-4 rounded-full"
              >
                Show Stocked Staples
              </Button>
            </div>
          ) : (
            <div className="space-y-6">
              {GROCERY_CATEGORIES.map((category) => {
                const categoryItems = grouped[category];
                if (!categoryItems || categoryItems.length === 0) return null;
                return (
                  <section key={category} className="space-y-2">
                    <div className="flex items-baseline justify-between border-b pb-1.5">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-accent">
                        {category}
                      </h3>
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {categoryItems.length}
                      </span>
                    </div>
                    <ul className="divide-y">
                      {categoryItems.map((item) => {
                        const isStaple = stapleItemIds.has(item.id);
                        return (
                          <li
                            key={item.id}
                            className="flex items-start justify-between gap-3 py-2.5"
                          >
                            <label className="flex flex-1 cursor-pointer items-start gap-3">
                              <Checkbox
                                checked={item.checked}
                                onCheckedChange={() => toggleItem(item.id)}
                                className="mt-0.5"
                              />
                              <div className="min-w-0 flex-1">
                                <div
                                  className={cn(
                                    "text-sm font-medium leading-snug transition",
                                    item.checked && "text-muted-foreground line-through",
                                  )}
                                >
                                  {item.displayText}
                                  {isStaple && (
                                    <span className="ml-1.5 text-[11px] font-medium text-accent">
                                      (In Pantry)
                                    </span>
                                  )}
                                </div>
                                <div className="truncate text-xs text-muted-foreground">
                                  From {item.recipeTitle}
                                </div>
                              </div>
                            </label>
                            <button
                              type="button"
                              onClick={() => removeItem(item.id)}
                              className="rounded p-1 text-muted-foreground transition hover:bg-muted hover:text-destructive"
                              aria-label={`Remove ${item.displayText}`}
                            >
                              <Trash2 className="size-3.5" />
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                );
              })}
            </div>
          )}
        </div>

        {items.length > 0 && (
          <SheetFooter className="flex-col gap-2 border-t pt-4 sm:flex-row sm:justify-between">
            <MasterPrepBlueprintDialog
              recipes={shoppingRecipes}
              sourceLabel="Grocery List"
              emptyHint="Add recipes to your Grocery List first to generate a prep blueprint."
              className="w-full sm:w-auto"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={checkedCount === 0}
              onClick={() => {
                clearChecked();
                toast.success("Cleared checked items");
              }}
              className="w-full rounded-full sm:w-auto"
            >
              Clear Checked ({checkedCount})
            </Button>
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  );
}
