import { useEffect, useMemo, useState } from "react";
import type { Recipe } from "./recipes";
import { scaleIngredientText } from "./power-features";
import { isIngredientInPermanentPantry, usePermanentPantry } from "./pantry-staples";

export type GroceryCategory = "Produce" | "Protein" | "Dairy" | "Pantry & Spices";

export const GROCERY_CATEGORIES: GroceryCategory[] = [
  "Produce",
  "Protein",
  "Dairy",
  "Pantry & Spices",
];

export interface ShoppingListItem {
  id: string;
  recipeId: string;
  recipeTitle: string;
  canonicalName: string;
  displayText: string;
  category: GroceryCategory;
  checked: boolean;
  addedAt: string;
}

const STORAGE_KEY = "syncchef_shopping_list_v1";
const CHANGE_EVENT = "syncchef:shopping-list-updated";

export function mapIngredientCategory(
  rawCategory: string | null | undefined,
  canonicalName: string,
): GroceryCategory {
  const cat = (rawCategory ?? "").toLowerCase().trim();
  const ing = canonicalName.toLowerCase().trim();

  if (
    cat === "produce" ||
    /garlic|onion|scallion|pepper|tomato|zucchini|lemon|ginger|cucumber|herb|cilantro|basil|spinach/.test(
      ing,
    )
  ) {
    return "Produce";
  }
  if (cat === "protein" || /chicken|beef|pork|tofu|paneer|salmon|shrimp|fish|egg/.test(ing)) {
    return "Protein";
  }
  if (cat === "dairy" || /yogurt|milk|cheese|cream|butter|mascarpone|ghee/.test(ing)) {
    return "Dairy";
  }
  return "Pantry & Spices";
}

function readItems(): ShoppingListItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ShoppingListItem[]) : [];
  } catch {
    return [];
  }
}

function writeItems(items: ShoppingListItem[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
  } catch {
    // ignore storage errors
  }
}

export function addRecipeToShoppingList(
  recipe: Recipe,
  multiplier = 1,
): { addedCount: number; alreadyPresentCount: number } {
  const current = readItems();
  let addedCount = 0;
  let alreadyPresentCount = 0;
  const next = [...current];

  for (const ing of recipe.recipe_ingredients) {
    const scaledDisplay = scaleIngredientText(ing.display_text, multiplier);
    const exists = next.some(
      (item) =>
        item.recipeId === recipe.id &&
        item.canonicalName.toLowerCase() === ing.canonical_name.toLowerCase(),
    );
    if (exists) {
      alreadyPresentCount++;
      continue;
    }
    next.push({
      id: `${recipe.id}:${ing.id}:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`,
      recipeId: recipe.id,
      recipeTitle: recipe.title,
      canonicalName: ing.canonical_name,
      displayText: scaledDisplay,
      category: mapIngredientCategory(ing.category, ing.canonical_name),
      checked: false,
      addedAt: new Date().toISOString(),
    });
    addedCount++;
  }

  if (addedCount > 0) {
    writeItems(next);
  }
  return { addedCount, alreadyPresentCount };
}

export function addFeastMenuToShoppingList(
  entries: Array<{ recipe: Recipe; multiplier: number }>,
): { addedCount: number; updatedCount: number; recipeCount: number } {
  const current = readItems();
  const next = [...current];
  let addedCount = 0;
  let updatedCount = 0;
  let recipeCount = 0;

  for (const { recipe, multiplier } of entries) {
    if (!recipe.recipe_ingredients.length) continue;
    recipeCount++;
    for (const ing of recipe.recipe_ingredients) {
      const scaledDisplay = scaleIngredientText(ing.display_text, multiplier);
      const existingIdx = next.findIndex(
        (item) =>
          item.recipeId === recipe.id &&
          item.canonicalName.toLowerCase() === ing.canonical_name.toLowerCase(),
      );
      if (existingIdx >= 0) {
        const existing = next[existingIdx]!;
        if (existing.displayText !== scaledDisplay) {
          next[existingIdx] = {
            ...existing,
            displayText: scaledDisplay,
            checked: false,
          };
          updatedCount++;
        }
        continue;
      }
      next.push({
        id: `${recipe.id}:${ing.id}:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`,
        recipeId: recipe.id,
        recipeTitle: recipe.title,
        canonicalName: ing.canonical_name,
        displayText: scaledDisplay,
        category: mapIngredientCategory(ing.category, ing.canonical_name),
        checked: false,
        addedAt: new Date().toISOString(),
      });
      addedCount++;
    }
  }

  if (addedCount > 0 || updatedCount > 0) {
    writeItems(next);
  }
  return { addedCount, updatedCount, recipeCount };
}

export function toggleShoppingItem(id: string) {
  const next = readItems().map((item) =>
    item.id === id ? { ...item, checked: !item.checked } : item,
  );
  writeItems(next);
}

export function removeShoppingItem(id: string) {
  const next = readItems().filter((item) => item.id !== id);
  writeItems(next);
}

export function clearCheckedShoppingItems() {
  const next = readItems().filter((item) => !item.checked);
  writeItems(next);
}

export function clearAllShoppingItems() {
  writeItems([]);
}

export function groupShoppingItems(
  items: ShoppingListItem[],
): Record<GroceryCategory, ShoppingListItem[]> {
  const grouped: Record<GroceryCategory, ShoppingListItem[]> = {
    Produce: [],
    Protein: [],
    Dairy: [],
    "Pantry & Spices": [],
  };
  for (const item of items) {
    const bucket = grouped[item.category] ?? grouped["Pantry & Spices"];
    bucket.push(item);
  }
  return grouped;
}

export function filterShoppingItemsByPantry(
  items: ShoppingListItem[],
  staples: string[],
  hideStaples: boolean,
): {
  visibleItems: ShoppingListItem[];
  stapleItemIds: Set<string>;
  hiddenStaplesCount: number;
} {
  const stapleItemIds = new Set<string>();
  for (const item of items) {
    if (isIngredientInPermanentPantry(item.canonicalName, item.displayText, staples)) {
      stapleItemIds.add(item.id);
    }
  }
  const visibleItems = hideStaples ? items.filter((item) => !stapleItemIds.has(item.id)) : items;
  return {
    visibleItems,
    stapleItemIds,
    hiddenStaplesCount: stapleItemIds.size,
  };
}

export function useShoppingList() {
  const [items, setItems] = useState<ShoppingListItem[]>(() => readItems());
  const { staples, hideInGrocery, setHideStaplesInGrocery } = usePermanentPantry();

  useEffect(() => {
    const sync = () => setItems(readItems());
    sync();
    window.addEventListener(CHANGE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const { visibleItems, stapleItemIds, hiddenStaplesCount } = useMemo(
    () => filterShoppingItemsByPantry(items, staples, hideInGrocery),
    [items, staples, hideInGrocery],
  );

  const grouped = useMemo(() => groupShoppingItems(visibleItems), [visibleItems]);
  const uncheckedCount = visibleItems.filter((i) => !i.checked).length;
  const checkedCount = visibleItems.length - uncheckedCount;

  return {
    items,
    visibleItems,
    stapleItemIds,
    hiddenStaplesCount,
    hideInGrocery,
    setHideStaplesInGrocery,
    grouped,
    uncheckedCount,
    checkedCount,
    toggleItem: toggleShoppingItem,
    removeItem: removeShoppingItem,
    clearChecked: clearCheckedShoppingItems,
    clearAll: clearAllShoppingItems,
  };
}
