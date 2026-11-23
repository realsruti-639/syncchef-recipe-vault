import { useEffect, useState } from "react";
import type { Recipe } from "./recipes";
import { addRecipeToShoppingList } from "./shopping-list";

export const MEAL_PLAN_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
export type MealPlanDay = (typeof MEAL_PLAN_DAYS)[number];
export type MealPlanSlot = "lunch" | "dinner";

export interface PlannedMealEntry {
  recipeId: string;
  recipeTitle: string;
  thumbnailUrl: string | null;
  prepTimeMinutes: number | null;
}

export type WeeklyMealPlan = Record<
  MealPlanDay,
  {
    lunch: PlannedMealEntry | null;
    dinner: PlannedMealEntry | null;
  }
>;

const STORAGE_KEY = "syncchef_meal_plan_v1";
const CHANGE_EVENT = "syncchef:meal-plan-updated";

export function createEmptyMealPlan(): WeeklyMealPlan {
  return {
    Mon: { lunch: null, dinner: null },
    Tue: { lunch: null, dinner: null },
    Wed: { lunch: null, dinner: null },
    Thu: { lunch: null, dinner: null },
    Fri: { lunch: null, dinner: null },
    Sat: { lunch: null, dinner: null },
    Sun: { lunch: null, dinner: null },
  };
}

function readMealPlan(): WeeklyMealPlan {
  if (typeof window === "undefined") return createEmptyMealPlan();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return createEmptyMealPlan();
    const parsed = JSON.parse(raw) as Partial<WeeklyMealPlan>;
    const base = createEmptyMealPlan();
    for (const day of MEAL_PLAN_DAYS) {
      if (parsed[day]) {
        base[day] = {
          lunch: parsed[day]?.lunch ?? null,
          dinner: parsed[day]?.dinner ?? null,
        };
      }
    }
    return base;
  } catch {
    return createEmptyMealPlan();
  }
}

function writeMealPlan(plan: WeeklyMealPlan) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(plan));
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
  } catch {
    // ignore storage errors
  }
}

export function assignMealToPlan(day: MealPlanDay, slot: MealPlanSlot, recipe: Recipe) {
  const plan = readMealPlan();
  plan[day] = {
    ...plan[day],
    [slot]: {
      recipeId: recipe.id,
      recipeTitle: recipe.title,
      thumbnailUrl: recipe.thumbnail_url,
      prepTimeMinutes: recipe.prep_time_minutes,
    },
  };
  writeMealPlan(plan);
}

export function clearMealPlanSlot(day: MealPlanDay, slot: MealPlanSlot) {
  const plan = readMealPlan();
  plan[day] = {
    ...plan[day],
    [slot]: null,
  };
  writeMealPlan(plan);
}

export function clearWholeMealPlan() {
  writeMealPlan(createEmptyMealPlan());
}

export function countPlannedMeals(plan: WeeklyMealPlan): number {
  let count = 0;
  for (const day of MEAL_PLAN_DAYS) {
    if (plan[day].lunch) count++;
    if (plan[day].dinner) count++;
  }
  return count;
}

export function sendMealPlanToShoppingList(
  plan: WeeklyMealPlan,
  recipes: Recipe[],
): { mealsSent: number; ingredientsAdded: number } {
  const byId = new Map(recipes.map((r) => [r.id, r]));
  let mealsSent = 0;
  let ingredientsAdded = 0;

  for (const day of MEAL_PLAN_DAYS) {
    for (const slot of ["lunch", "dinner"] as const) {
      const entry = plan[day][slot];
      if (!entry) continue;
      const recipe = byId.get(entry.recipeId);
      if (!recipe) continue;
      mealsSent++;
      const res = addRecipeToShoppingList(recipe, 1);
      ingredientsAdded += res.addedCount;
    }
  }

  return { mealsSent, ingredientsAdded };
}

export function useMealPlan() {
  const [plan, setPlan] = useState<WeeklyMealPlan>(() => readMealPlan());

  useEffect(() => {
    const sync = () => setPlan(readMealPlan());
    sync();
    window.addEventListener(CHANGE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  return {
    plan,
    plannedCount: countPlannedMeals(plan),
    assignMeal: assignMealToPlan,
    clearSlot: clearMealPlanSlot,
    clearWeek: clearWholeMealPlan,
  };
}
