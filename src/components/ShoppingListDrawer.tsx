import { ShoppingCart, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { GROCERY_CATEGORIES, useShoppingList } from "@/lib/shopping-list";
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
  const { items, grouped, uncheckedCount, checkedCount, toggleItem, removeItem, clearChecked } =
    useShoppingList();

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
            Ingredients grouped by aisle with source recipe attribution.
          </SheetDescription>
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
                      {categoryItems.map((item) => (
                        <li key={item.id} className="flex items-start justify-between gap-3 py-2.5">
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
                      ))}
                    </ul>
                  </section>
                );
              })}
            </div>
          )}
        </div>

        {items.length > 0 && (
          <SheetFooter className="border-t pt-4 sm:justify-between">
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
