import type { AuthChangeEvent, Session, SupabaseClient, User } from "@supabase/supabase-js";
import type { Database, Tables } from "./types";

type RecipeRow = Tables<"recipes">;
type IngredientRow = Tables<"recipe_ingredients">;
type RecipeWithIngredients = RecipeRow & { recipe_ingredients: IngredientRow[] };

const STORAGE_SESSION_KEY = "syncchef_mock_session";
const STORAGE_RECIPES_KEY = "syncchef_mock_recipes";

const SEED_RECIPES: RecipeWithIngredients[] = [
  {
    id: "11111111-1111-1111-1111-111111111111",
    user_id: null,
    source_url: "https://www.youtube.com/shorts/teriyaki",
    platform: "youtube",
    title: "Japanese Chicken Teriyaki",
    thumbnail_url: "https://images.unsplash.com/photo-1609183480237-ccbb2d7c5772?w=800&q=80",
    cuisine: ["Japanese"],
    meal_type: ["Dinner"],
    prep_time_minutes: 25,
    difficulty: "Easy",
    equipment: ["Skillet"],
    dietary_tags: ["Dairy-free"],
    instructions: [
      "Pat chicken thighs dry and season lightly with salt.",
      "Sear skin-side down in a hot skillet for 6–7 minutes until golden.",
      "Flip and cook 4 more minutes.",
      "Whisk soy sauce, mirin, sake and sugar; pour into the pan.",
      "Simmer, spooning sauce over the chicken until glossy and thick.",
      "Slice and serve over rice with sesame seeds and scallions.",
    ],
    flavor_profile: "Sweet & savory",
    raw_text: null,
    sync_status: "synced",
    created_at: "2026-01-04T12:00:00.000Z",
    recipe_ingredients: [
      {
        id: "ing-1-1",
        recipe_id: "11111111-1111-1111-1111-111111111111",
        canonical_name: "chicken",
        display_text: "500g boneless chicken thighs",
        category: "Protein",
      },
      {
        id: "ing-1-2",
        recipe_id: "11111111-1111-1111-1111-111111111111",
        canonical_name: "soy sauce",
        display_text: "3 tbsp soy sauce",
        category: "Pantry",
      },
      {
        id: "ing-1-3",
        recipe_id: "11111111-1111-1111-1111-111111111111",
        canonical_name: "mirin",
        display_text: "2 tbsp mirin",
        category: "Pantry",
      },
      {
        id: "ing-1-4",
        recipe_id: "11111111-1111-1111-1111-111111111111",
        canonical_name: "sake",
        display_text: "1 tbsp sake",
        category: "Pantry",
      },
      {
        id: "ing-1-5",
        recipe_id: "11111111-1111-1111-1111-111111111111",
        canonical_name: "sugar",
        display_text: "1 tbsp sugar",
        category: "Pantry",
      },
      {
        id: "ing-1-6",
        recipe_id: "11111111-1111-1111-1111-111111111111",
        canonical_name: "rice",
        display_text: "2 cups steamed rice",
        category: "Grain",
      },
    ],
  },
  {
    id: "22222222-2222-2222-2222-222222222222",
    user_id: null,
    source_url: "https://www.instagram.com/reel/chilioilnoodles",
    platform: "instagram",
    title: "Spicy Chili Oil Noodles",
    thumbnail_url: "https://images.unsplash.com/photo-1569718212165-3a8278d5f624?w=800&q=80",
    cuisine: ["Chinese"],
    meal_type: ["Lunch", "Dinner"],
    prep_time_minutes: 15,
    difficulty: "Easy",
    equipment: ["Pot"],
    dietary_tags: ["Vegetarian"],
    instructions: [
      "Boil noodles according to package; reserve a splash of water.",
      "In a bowl add garlic, chili flakes, sesame seeds and scallion whites.",
      "Heat oil until shimmering and pour over the aromatics.",
      "Stir in soy sauce, black vinegar and a pinch of sugar.",
      "Toss noodles in the sauce with a little noodle water.",
      "Top with scallion greens.",
    ],
    flavor_profile: "Spicy & numbing",
    raw_text: null,
    sync_status: "synced",
    created_at: "2026-01-03T12:00:00.000Z",
    recipe_ingredients: [
      {
        id: "ing-2-1",
        recipe_id: "22222222-2222-2222-2222-222222222222",
        canonical_name: "noodles",
        display_text: "200g wheat noodles",
        category: "Grain",
      },
      {
        id: "ing-2-2",
        recipe_id: "22222222-2222-2222-2222-222222222222",
        canonical_name: "garlic",
        display_text: "4 cloves garlic, minced",
        category: "Produce",
      },
      {
        id: "ing-2-3",
        recipe_id: "22222222-2222-2222-2222-222222222222",
        canonical_name: "chili flakes",
        display_text: "2 tbsp chili flakes",
        category: "Spice",
      },
      {
        id: "ing-2-4",
        recipe_id: "22222222-2222-2222-2222-222222222222",
        canonical_name: "scallion",
        display_text: "2 scallions, sliced",
        category: "Produce",
      },
      {
        id: "ing-2-5",
        recipe_id: "22222222-2222-2222-2222-222222222222",
        canonical_name: "soy sauce",
        display_text: "2 tbsp soy sauce",
        category: "Pantry",
      },
      {
        id: "ing-2-6",
        recipe_id: "22222222-2222-2222-2222-222222222222",
        canonical_name: "black vinegar",
        display_text: "1 tbsp black vinegar",
        category: "Pantry",
      },
    ],
  },
  {
    id: "33333333-3333-3333-3333-333333333333",
    user_id: null,
    source_url: "https://www.pinterest.com/pin/paneertikkabowl",
    platform: "pinterest",
    title: "Paneer Tikka Bowl",
    thumbnail_url: "https://images.unsplash.com/photo-1631452180519-c014fe946bc7?w=800&q=80",
    cuisine: ["Indian"],
    meal_type: ["Lunch"],
    prep_time_minutes: 35,
    difficulty: "Medium",
    equipment: ["Oven", "Sheet pan"],
    dietary_tags: ["Vegetarian", "Gluten-free"],
    instructions: [
      "Mix yogurt, ginger-garlic paste, tikka masala, chili and lemon.",
      "Coat paneer cubes, peppers and onion; marinate 15 minutes.",
      "Roast at 220°C for 15–18 minutes until charred at the edges.",
      "Cook basmati rice and make a quick mint-yogurt sauce.",
      "Assemble bowls with rice, tikka, cucumber and sauce.",
    ],
    flavor_profile: "Smoky & tangy",
    raw_text: null,
    sync_status: "synced",
    created_at: "2026-01-02T12:00:00.000Z",
    recipe_ingredients: [
      {
        id: "ing-3-1",
        recipe_id: "33333333-3333-3333-3333-333333333333",
        canonical_name: "paneer",
        display_text: "250g paneer, cubed",
        category: "Protein",
      },
      {
        id: "ing-3-2",
        recipe_id: "33333333-3333-3333-3333-333333333333",
        canonical_name: "yogurt",
        display_text: "1/2 cup thick yogurt",
        category: "Dairy",
      },
      {
        id: "ing-3-3",
        recipe_id: "33333333-3333-3333-3333-333333333333",
        canonical_name: "bell pepper",
        display_text: "1 bell pepper, chunked",
        category: "Produce",
      },
      {
        id: "ing-3-4",
        recipe_id: "33333333-3333-3333-3333-333333333333",
        canonical_name: "onion",
        display_text: "1 red onion",
        category: "Produce",
      },
      {
        id: "ing-3-5",
        recipe_id: "33333333-3333-3333-3333-333333333333",
        canonical_name: "tikka masala",
        display_text: "2 tsp tikka masala",
        category: "Spice",
      },
      {
        id: "ing-3-6",
        recipe_id: "33333333-3333-3333-3333-333333333333",
        canonical_name: "rice",
        display_text: "1 cup basmati rice",
        category: "Grain",
      },
    ],
  },
  {
    id: "44444444-4444-4444-4444-444444444444",
    user_id: null,
    source_url: "https://www.youtube.com/shorts/matchatiramisu",
    platform: "youtube",
    title: "Matcha Tiramisu",
    thumbnail_url: "https://images.unsplash.com/photo-1571877227200-a0d98ea607e9?w=800&q=80",
    cuisine: ["Japanese", "Italian"],
    meal_type: ["Dessert"],
    prep_time_minutes: 30,
    difficulty: "Medium",
    equipment: ["Mixer", "Dish"],
    dietary_tags: ["Vegetarian"],
    instructions: [
      "Whisk matcha with hot water and cool to make the soaking liquid.",
      "Beat egg yolks with sugar until pale, then fold in mascarpone.",
      "Whip cream to soft peaks and fold into the mascarpone mix.",
      "Dip ladyfingers briefly in matcha and layer in a dish.",
      "Alternate with cream; finish with a cream layer.",
      "Chill at least 4 hours and dust with matcha before serving.",
    ],
    flavor_profile: "Earthy & creamy",
    raw_text: null,
    sync_status: "synced",
    created_at: "2026-01-01T12:00:00.000Z",
    recipe_ingredients: [
      {
        id: "ing-4-1",
        recipe_id: "44444444-4444-4444-4444-444444444444",
        canonical_name: "matcha",
        display_text: "2 tbsp matcha powder",
        category: "Pantry",
      },
      {
        id: "ing-4-2",
        recipe_id: "44444444-4444-4444-4444-444444444444",
        canonical_name: "mascarpone",
        display_text: "250g mascarpone",
        category: "Dairy",
      },
      {
        id: "ing-4-3",
        recipe_id: "44444444-4444-4444-4444-444444444444",
        canonical_name: "ladyfingers",
        display_text: "20 ladyfingers",
        category: "Bakery",
      },
      {
        id: "ing-4-4",
        recipe_id: "44444444-4444-4444-4444-444444444444",
        canonical_name: "egg",
        display_text: "3 egg yolks",
        category: "Protein",
      },
      {
        id: "ing-4-5",
        recipe_id: "44444444-4444-4444-4444-444444444444",
        canonical_name: "cream",
        display_text: "200ml heavy cream",
        category: "Dairy",
      },
    ],
  },
];

let memorySession: Session | null = null;
let memoryRecipes: RecipeWithIngredients[] = [...SEED_RECIPES];

function hasLocalStorage(): boolean {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

function loadSession(): Session | null {
  if (!hasLocalStorage()) return memorySession;
  try {
    const raw = window.localStorage.getItem(STORAGE_SESSION_KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return memorySession;
  }
}

function saveSession(session: Session | null) {
  memorySession = session;
  if (!hasLocalStorage()) return;
  try {
    if (session) window.localStorage.setItem(STORAGE_SESSION_KEY, JSON.stringify(session));
    else window.localStorage.removeItem(STORAGE_SESSION_KEY);
  } catch {
    // ignore storage errors
  }
}

function loadRecipes(): RecipeWithIngredients[] {
  if (!hasLocalStorage()) return memoryRecipes;
  try {
    const raw = window.localStorage.getItem(STORAGE_RECIPES_KEY);
    if (!raw) return memoryRecipes;
    const parsed = JSON.parse(raw) as RecipeWithIngredients[];
    return Array.isArray(parsed) ? parsed : memoryRecipes;
  } catch {
    return memoryRecipes;
  }
}

function saveRecipes(recipes: RecipeWithIngredients[]) {
  memoryRecipes = recipes;
  if (!hasLocalStorage()) return;
  try {
    window.localStorage.setItem(STORAGE_RECIPES_KEY, JSON.stringify(recipes));
  } catch {
    // ignore storage errors
  }
}

function createMockSession(email: string): Session {
  const now = Math.floor(Date.now() / 1000);
  const user: User = {
    id: "00000000-0000-0000-0000-000000000001",
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: { email },
    aud: "authenticated",
    confirmation_sent_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    email,
    role: "authenticated",
    updated_at: new Date().toISOString(),
  };
  return {
    access_token: "mock-access-token",
    refresh_token: "mock-refresh-token",
    expires_in: 3600,
    expires_at: now + 3600,
    token_type: "bearer",
    user,
  };
}

type AuthListener = (event: AuthChangeEvent, session: Session | null) => void;
const listeners = new Set<AuthListener>();

function emitAuth(event: AuthChangeEvent, session: Session | null) {
  for (const listener of listeners) {
    try {
      listener(event, session);
    } catch {
      // ignore listener errors
    }
  }
}

export function createMockSupabaseClient(): SupabaseClient<Database> {
  console.warn(
    "[AI Studio] Supabase env vars not configured — using local in-memory/localStorage mock client",
  );

  const auth = {
    async getSession() {
      return { data: { session: loadSession() }, error: null };
    },
    async getUser() {
      const session = loadSession();
      return { data: { user: session?.user ?? null }, error: null };
    },
    async signInWithPassword({ email }: { email: string; password: string }) {
      const session = createMockSession(email.trim() || "chef@syncchef.local");
      saveSession(session);
      emitAuth("SIGNED_IN", session);
      return { data: { user: session.user, session }, error: null };
    },
    async signUp({ email }: { email: string; password: string }) {
      const session = createMockSession(email.trim() || "chef@syncchef.local");
      saveSession(session);
      emitAuth("SIGNED_IN", session);
      return { data: { user: session.user, session }, error: null };
    },
    async signOut() {
      saveSession(null);
      emitAuth("SIGNED_OUT", null);
      return { error: null };
    },
    onAuthStateChange(callback: AuthListener) {
      listeners.add(callback);
      return {
        data: {
          subscription: {
            id: "mock-sub",
            callback,
            unsubscribe: () => {
              listeners.delete(callback);
            },
          },
        },
      };
    },
  };

  const from = (table: string) => {
    if (table === "recipe_ingredients") {
      return {
        select: () => ({
          order: async () => ({ data: [], error: null }),
          eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
        }),
        delete: () => ({
          async eq(column: keyof IngredientRow, value: unknown) {
            const current = loadRecipes();
            const updated = current.map((recipe) => {
              if (column === "recipe_id" && recipe.id === value) {
                return { ...recipe, recipe_ingredients: [] };
              }
              return {
                ...recipe,
                recipe_ingredients: recipe.recipe_ingredients.filter(
                  (ing) => ing[column] !== value,
                ),
              };
            });
            saveRecipes(updated);
            return { data: null, error: null };
          },
        }),
        async insert(payload: Partial<IngredientRow> | Array<Partial<IngredientRow>>) {
          const rows = Array.isArray(payload) ? payload : [payload];
          const current = loadRecipes();
          const created: IngredientRow[] = rows.map((row, idx) => ({
            id:
              row.id ??
              (typeof crypto !== "undefined" && "randomUUID" in crypto
                ? crypto.randomUUID()
                : `ing-${Date.now()}-${idx}`),
            recipe_id: row.recipe_id ?? "",
            canonical_name: row.canonical_name ?? "",
            display_text: row.display_text ?? "",
            category: row.category ?? null,
          }));
          const byRecipe = new Map<string, IngredientRow[]>();
          for (const ing of created) {
            const list = byRecipe.get(ing.recipe_id) ?? [];
            list.push(ing);
            byRecipe.set(ing.recipe_id, list);
          }
          const updated = current.map((recipe) => {
            const added = byRecipe.get(recipe.id);
            if (!added) return recipe;
            return {
              ...recipe,
              recipe_ingredients: [...recipe.recipe_ingredients, ...added],
            };
          });
          saveRecipes(updated);
          return { data: created, error: null };
        },
      };
    }

    if (table !== "recipes") {
      return {
        select: () => ({
          order: async () => ({ data: [], error: null }),
          eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
        }),
        insert: async () => ({ data: null, error: null }),
      };
    }

    return {
      select(_columns?: string) {
        let items = loadRecipes();
        const builder = {
          order(column: keyof RecipeWithIngredients, opts?: { ascending?: boolean }) {
            const asc = opts?.ascending ?? true;
            const sorted = [...items].sort((a, b) => {
              const av = String(a[column] ?? "");
              const bv = String(b[column] ?? "");
              return asc ? av.localeCompare(bv) : bv.localeCompare(av);
            });
            return Promise.resolve({ data: sorted, error: null });
          },
          eq(column: keyof RecipeWithIngredients, value: unknown) {
            items = items.filter((item) => item[column] === value);
            return {
              maybeSingle: async () => ({ data: items[0] ?? null, error: null }),
              single: async () => ({ data: items[0] ?? null, error: null }),
            };
          },
          then(
            onfulfilled?: (value: { data: RecipeWithIngredients[]; error: null }) => unknown,
            onrejected?: (reason: unknown) => unknown,
          ) {
            return Promise.resolve({ data: items, error: null }).then(onfulfilled, onrejected);
          },
        };
        return builder;
      },
      insert(payload: Partial<RecipeRow> | Array<Partial<RecipeRow>>) {
        const rows = Array.isArray(payload) ? payload : [payload];
        const current = loadRecipes();
        const created: RecipeWithIngredients[] = rows.map((row) => ({
          id:
            row.id ??
            (typeof crypto !== "undefined" && "randomUUID" in crypto
              ? crypto.randomUUID()
              : `recipe-${Date.now()}`),
          user_id: row.user_id ?? null,
          source_url: row.source_url ?? "",
          platform: row.platform ?? "instagram",
          title: row.title ?? "Untitled recipe",
          thumbnail_url: row.thumbnail_url ?? null,
          cuisine: row.cuisine ?? [],
          meal_type: row.meal_type ?? [],
          prep_time_minutes: row.prep_time_minutes ?? null,
          difficulty: row.difficulty ?? null,
          equipment: row.equipment ?? [],
          dietary_tags: row.dietary_tags ?? [],
          instructions: row.instructions ?? [],
          flavor_profile: row.flavor_profile ?? null,
          raw_text: row.raw_text ?? null,
          sync_status: row.sync_status ?? "pending",
          created_at: row.created_at ?? new Date().toISOString(),
          recipe_ingredients: [],
        }));
        saveRecipes([...created, ...current]);
        return {
          select: () => ({
            single: async () => ({ data: created[0] ?? null, error: null }),
            maybeSingle: async () => ({ data: created[0] ?? null, error: null }),
            then: (
              onfulfilled?: (value: { data: RecipeWithIngredients[]; error: null }) => unknown,
              onrejected?: (reason: unknown) => unknown,
            ) => Promise.resolve({ data: created, error: null }).then(onfulfilled, onrejected),
          }),
          then(
            onfulfilled?: (value: { data: RecipeWithIngredients[]; error: null }) => unknown,
            onrejected?: (reason: unknown) => unknown,
          ) {
            return Promise.resolve({ data: created, error: null }).then(onfulfilled, onrejected);
          },
        };
      },
      update(patch: Partial<RecipeRow>) {
        return {
          eq(column: keyof RecipeWithIngredients, value: unknown) {
            const current = loadRecipes();
            let updatedRow: RecipeWithIngredients | null = null;
            const next = current.map((r) => {
              if (r[column] === value) {
                updatedRow = { ...r, ...patch };
                return updatedRow;
              }
              return r;
            });
            saveRecipes(next);
            return {
              select: () => ({
                single: async () => ({ data: updatedRow, error: null }),
                maybeSingle: async () => ({ data: updatedRow, error: null }),
              }),
            };
          },
        };
      },
    };
  };

  return { auth, from } as unknown as SupabaseClient<Database>;
}
