import { useEffect, useState } from "react";
import type { Platform, Recipe, SaveRecipeInput } from "./recipes";
import { encodeRecipeMeta, type RecipeCompanionMeta } from "./companion-meta";

const DB_NAME = "syncchef_offline_v1";
const DB_VERSION = 1;
const STORE_RECIPES = "recipes";
const STORE_QUEUE = "action_queue";

const LOCAL_QUEUE_KEY = "syncchef_offline_queue_v1";
const LOCAL_GEMINI_MODEL_KEY = "syncchef_gemini_model_v1";
const LOCAL_RECIPES_FALLBACK_KEY = "syncchef_offline_recipes_fallback_v1";

export const OFFLINE_QUEUE_EVENT = "syncchef:offline-queue-updated";
export const OFFLINE_SYNC_STATUS_EVENT = "syncchef:offline-sync-status";

export interface CachedGeminiModelInfo {
  activeModel: string;
  candidates: string[];
  discoveredAt: string;
  source: "api" | "fallback";
}

export type OfflineQueuedAction =
  | {
      id: string;
      createdAt: string;
      type: "save_companion_meta";
      recipeId: string;
      encodedRawText: string;
      meta: RecipeCompanionMeta;
    }
  | {
      id: string;
      createdAt: string;
      type: "extract_and_save_url";
      tempId: string;
      url: string;
      notes?: string | undefined;
      hintTitle?: string | undefined;
      collectionTag?: string | undefined;
    }
  | {
      id: string;
      createdAt: string;
      type: "create_recipe";
      tempId: string;
      input: SaveRecipeInput;
    }
  | {
      id: string;
      createdAt: string;
      type: "delete_recipe";
      recipeId: string;
    };

export function isBrowserOnline(): boolean {
  if (typeof navigator === "undefined") return true;
  return navigator.onLine !== false;
}

export function isNetworkError(err: unknown): boolean {
  if (!isBrowserOnline()) return true;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("failed to fetch") ||
    msg.includes("networkerror") ||
    msg.includes("network request failed") ||
    msg.includes("fetch failed") ||
    msg.includes("load failed") ||
    msg.includes("err_internet_disconnected") ||
    msg.includes("offline")
  );
}

/** Pure queue reducer supporting deduplication of companion meta & temp offline items. */
export function mergeQueuedAction(
  existing: OfflineQueuedAction[],
  incoming: OfflineQueuedAction,
): OfflineQueuedAction[] {
  if (incoming.type === "save_companion_meta") {
    const filtered = existing.filter(
      (a) => !(a.type === "save_companion_meta" && a.recipeId === incoming.recipeId),
    );
    return [...filtered, incoming];
  }

  if (incoming.type === "delete_recipe") {
    const isLocalPendingTemp = existing.some(
      (a) =>
        (a.type === "extract_and_save_url" || a.type === "create_recipe") &&
        a.tempId === incoming.recipeId,
    );
    if (isLocalPendingTemp) {
      return existing.filter((a) => {
        if (a.type === "extract_and_save_url" || a.type === "create_recipe") {
          return a.tempId !== incoming.recipeId;
        }
        if (a.type === "save_companion_meta") {
          return a.recipeId !== incoming.recipeId;
        }
        return true;
      });
    }
    const alreadyQueued = existing.some(
      (a) => a.type === "delete_recipe" && a.recipeId === incoming.recipeId,
    );
    if (alreadyQueued) return existing;
    return [
      ...existing.filter(
        (a) => !(a.type === "save_companion_meta" && a.recipeId === incoming.recipeId),
      ),
      incoming,
    ];
  }

  return [...existing, incoming];
}

export function buildOfflinePendingRecipePlaceholder(params: {
  tempId: string;
  url: string;
  platform: Platform;
  hintTitle?: string | undefined;
  notes?: string | undefined;
  collectionTag?: string | undefined;
}): Recipe {
  const now = new Date().toISOString();
  const title = params.hintTitle?.trim() || "Queued Recipe (Offline)";
  const bodyLines = [
    "Saved while offline — full ingredients and cooking steps will automatically extract when internet reconnects.",
    `Queued URL: ${params.url}`,
    params.notes?.trim() ? `Notes: ${params.notes.trim()}` : null,
  ]
    .filter(Boolean)
    .join("\n\n");

  const meta: RecipeCompanionMeta = {
    tags: params.collectionTag ? ["Pending Sync", params.collectionTag.trim()] : ["Pending Sync"],
  };

  return {
    id: params.tempId,
    user_id: null,
    created_at: now,
    source_url: params.url,
    platform: params.platform,
    title,
    thumbnail_url: null,
    cuisine: ["Queued Offline"],
    meal_type: [],
    prep_time_minutes: null,
    difficulty: null,
    equipment: [],
    dietary_tags: [],
    instructions: [
      "Saved in offline queue. SyncChef will automatically extract full ingredients and steps once you are back online.",
    ],
    flavor_profile: "Queued offline — awaiting internet connection to extract.",
    raw_text: encodeRecipeMeta(bodyLines, meta),
    sync_status: "pending_offline",
    recipe_ingredients: [],
  };
}

/** Pure overlay combining cached/server recipes with any unsynced queued actions. */
export function applyOfflineOverlayToRecipes(
  baseRecipes: Recipe[],
  queue: OfflineQueuedAction[],
): Recipe[] {
  if (queue.length === 0) return baseRecipes;

  const deletedIds = new Set<string>();
  const metaUpdates = new Map<string, OfflineQueuedAction & { type: "save_companion_meta" }>();
  const pendingCreations: Recipe[] = [];

  for (const action of queue) {
    if (action.type === "delete_recipe") {
      deletedIds.add(action.recipeId);
    } else if (action.type === "save_companion_meta") {
      metaUpdates.set(action.recipeId, action);
    } else if (action.type === "create_recipe") {
      const now = action.createdAt;
      pendingCreations.push({
        id: action.tempId,
        user_id: null,
        created_at: now,
        source_url: action.input.source_url,
        platform: action.input.platform,
        title: action.input.title,
        thumbnail_url: action.input.thumbnail_url,
        cuisine: action.input.cuisine,
        meal_type: action.input.meal_type,
        prep_time_minutes: action.input.prep_time_minutes,
        difficulty: action.input.difficulty,
        equipment: action.input.equipment,
        dietary_tags: action.input.dietary_tags,
        instructions: action.input.instructions,
        flavor_profile: action.input.flavor_profile,
        raw_text: action.input.raw_text,
        sync_status: "pending_offline",
        recipe_ingredients: action.input.ingredients.map((ing, idx) => ({
          id: `${action.tempId}-ing-${idx}`,
          recipe_id: action.tempId,
          canonical_name: ing.canonical_name,
          display_text: ing.display_text,
          category: ing.category || null,
        })),
      });
    } else if (action.type === "extract_and_save_url") {
      const u = action.url.toLowerCase();
      const platform: Platform = u.includes("instagram.com")
        ? "instagram"
        : u.includes("pinterest.") || u.includes("pin.it")
          ? "pinterest"
          : "youtube";
      pendingCreations.push(
        buildOfflinePendingRecipePlaceholder({
          tempId: action.tempId,
          url: action.url,
          platform,
          hintTitle: action.hintTitle,
          notes: action.notes,
          collectionTag: action.collectionTag,
        }),
      );
    }
  }

  const baseIds = new Set(baseRecipes.map((r) => r.id));
  const mergedExisting = baseRecipes
    .filter((r) => !deletedIds.has(r.id))
    .map((r) => {
      const patch = metaUpdates.get(r.id);
      return patch ? { ...r, raw_text: patch.encodedRawText } : r;
    });

  const extraPending = pendingCreations
    .filter((p) => !baseIds.has(p.id) && !deletedIds.has(p.id))
    .map((p) => {
      const patch = metaUpdates.get(p.id);
      return patch ? { ...p, raw_text: patch.encodedRawText } : p;
    });

  return [...extraPending.reverse(), ...mergedExisting];
}

function openOfflineDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_RECIPES)) {
          db.createObjectStore(STORE_RECIPES, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORE_QUEUE)) {
          db.createObjectStore(STORE_QUEUE, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function readLocalQueueSync(): OfflineQueuedAction[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(LOCAL_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OfflineQueuedAction[]) : [];
  } catch {
    return [];
  }
}

function writeLocalQueueSync(queue: OfflineQueuedAction[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCAL_QUEUE_KEY, JSON.stringify(queue));
    window.dispatchEvent(new CustomEvent(OFFLINE_QUEUE_EVENT));
  } catch {
    // ignore storage quota errors
  }
}

export async function readOfflineActionQueue(): Promise<OfflineQueuedAction[]> {
  const db = await openOfflineDb();
  if (!db) return readLocalQueueSync();

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_QUEUE, "readonly");
      const store = tx.objectStore(STORE_QUEUE);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? (req.result as OfflineQueuedAction[]) : [];
        rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        if (rows.length > 0) {
          writeLocalQueueSync(rows);
          resolve(rows);
        } else {
          resolve(readLocalQueueSync());
        }
      };
      req.onerror = () => resolve(readLocalQueueSync());
    } catch {
      resolve(readLocalQueueSync());
    }
  });
}

async function persistOfflineActionQueue(queue: OfflineQueuedAction[]): Promise<void> {
  writeLocalQueueSync(queue);
  const db = await openOfflineDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_QUEUE, "readwrite");
      const store = tx.objectStore(STORE_QUEUE);
      store.clear();
      for (const action of queue) {
        store.put(action);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function enqueueOfflineAction(
  action: OfflineQueuedAction,
): Promise<OfflineQueuedAction[]> {
  const current = await readOfflineActionQueue();
  const next = mergeQueuedAction(current, action);
  await persistOfflineActionQueue(next);
  return next;
}

export async function removeOfflineQueuedAction(actionId: string): Promise<void> {
  const current = await readOfflineActionQueue();
  const next = current.filter((a) => a.id !== actionId);
  await persistOfflineActionQueue(next);
}

export async function replaceOfflineActionQueue(queue: OfflineQueuedAction[]): Promise<void> {
  await persistOfflineActionQueue(queue);
}

function writeLocalRecipesFallback(recipes: Recipe[]) {
  if (typeof window === "undefined") return;
  try {
    // Keep up to 150 recipes in lightweight fallback localStorage for environments where IDB is cleared
    const slice = recipes.slice(0, 150);
    window.localStorage.setItem(LOCAL_RECIPES_FALLBACK_KEY, JSON.stringify(slice));
  } catch {
    // ignore 5MB quota limits cleanly since IndexedDB holds the complete catalog
  }
}

function readLocalRecipesFallback(): Recipe[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(LOCAL_RECIPES_FALLBACK_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Recipe[]) : [];
  } catch {
    return [];
  }
}

export async function cacheRecipesOffline(recipes: Recipe[]): Promise<void> {
  writeLocalRecipesFallback(recipes);
  const db = await openOfflineDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_RECIPES, "readwrite");
      const store = tx.objectStore(STORE_RECIPES);
      store.clear();
      for (const recipe of recipes) {
        store.put(recipe);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function upsertRecipeOfflineCache(recipe: Recipe): Promise<void> {
  const db = await openOfflineDb();
  if (!db) {
    const fallback = readLocalRecipesFallback();
    const exists = fallback.some((r) => r.id === recipe.id);
    const next = exists
      ? fallback.map((r) => (r.id === recipe.id ? recipe : r))
      : [recipe, ...fallback];
    writeLocalRecipesFallback(next);
    return;
  }

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_RECIPES, "readwrite");
      tx.objectStore(STORE_RECIPES).put(recipe);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function removeRecipeFromOfflineCache(recipeId: string): Promise<void> {
  const fallback = readLocalRecipesFallback().filter((r) => r.id !== recipeId);
  writeLocalRecipesFallback(fallback);

  const db = await openOfflineDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_RECIPES, "readwrite");
      tx.objectStore(STORE_RECIPES).delete(recipeId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function readOfflineRecipesSnapshot(): Promise<Recipe[]> {
  const queue = await readOfflineActionQueue();
  const db = await openOfflineDb();
  let stored: Recipe[] = [];

  if (db) {
    stored = await new Promise<Recipe[]>((resolve) => {
      try {
        const tx = db.transaction(STORE_RECIPES, "readonly");
        const req = tx.objectStore(STORE_RECIPES).getAll();
        req.onsuccess = () => {
          const rows = Array.isArray(req.result) ? (req.result as Recipe[]) : [];
          rows.sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""));
          resolve(rows);
        };
        req.onerror = () => resolve(readLocalRecipesFallback());
      } catch {
        resolve(readLocalRecipesFallback());
      }
    });
  } else {
    stored = readLocalRecipesFallback();
  }

  return applyOfflineOverlayToRecipes(stored, queue);
}

export async function readOfflineRecipeById(recipeId: string): Promise<Recipe | null> {
  const all = await readOfflineRecipesSnapshot();
  return all.find((r) => r.id === recipeId) ?? null;
}

export function readCachedGeminiModelInfo(): CachedGeminiModelInfo | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LOCAL_GEMINI_MODEL_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedGeminiModelInfo;
    return parsed && typeof parsed.activeModel === "string" ? parsed : null;
  } catch {
    return null;
  }
}

export function writeCachedGeminiModelInfo(info: CachedGeminiModelInfo): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCAL_GEMINI_MODEL_KEY, JSON.stringify(info));
  } catch {
    // ignore storage errors
  }
}

/** Pre-caches recipe thumbnails into Cache Storage so photos load instantly offline. */
export async function warmOfflineThumbnailCache(recipes: Recipe[]): Promise<void> {
  if (typeof window === "undefined" || !isBrowserOnline() || !("caches" in window)) return;
  try {
    const cache = await caches.open("syncchef-media-v1");
    const urls = Array.from(
      new Set(
        recipes
          .map((r) => r.thumbnail_url)
          .filter((u): u is string => Boolean(u && u.startsWith("http"))),
      ),
    ).slice(0, 60);

    for (const url of urls) {
      const existing = await cache.match(url);
      if (existing) continue;
      try {
        const res = await fetch(url, { mode: "no-cors" });
        if (res) {
          await cache.put(url, res);
        }
      } catch {
        // ignore individual thumbnail fetch errors
      }
    }
  } catch {
    // ignore Cache API unavailability
  }
}

export function notifySyncStatusChange(detail: { syncing: boolean; lastSyncedAt?: string }) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(OFFLINE_SYNC_STATUS_EVENT, { detail }));
}

export function getSyncOfflineQueueCount(): number {
  return readLocalQueueSync().length;
}

export function useOnlineOfflineState() {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator === "undefined" ? true : navigator.onLine !== false,
  );
  const [pendingCount, setPendingCount] = useState<number>(() => readLocalQueueSync().length);
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);

  useEffect(() => {
    const refreshQueueCount = () => {
      setPendingCount(readLocalQueueSync().length);
      void readOfflineActionQueue().then((rows) => setPendingCount(rows.length));
    };

    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    const onSyncStatus = (ev: Event) => {
      const custom = ev as CustomEvent<{ syncing?: boolean; lastSyncedAt?: string }>;
      if (typeof custom.detail?.syncing === "boolean") {
        setIsSyncing(custom.detail.syncing);
      }
      if (custom.detail?.lastSyncedAt) {
        setLastSyncedAt(custom.detail.lastSyncedAt);
      }
    };

    setIsOnline(navigator.onLine !== false);
    refreshQueueCount();

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener(OFFLINE_QUEUE_EVENT, refreshQueueCount);
    window.addEventListener(OFFLINE_SYNC_STATUS_EVENT, onSyncStatus);
    window.addEventListener("storage", refreshQueueCount);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener(OFFLINE_QUEUE_EVENT, refreshQueueCount);
      window.removeEventListener(OFFLINE_SYNC_STATUS_EVENT, onSyncStatus);
      window.removeEventListener("storage", refreshQueueCount);
    };
  }, []);

  return {
    isOnline,
    pendingCount,
    isSyncing,
    lastSyncedAt,
  };
}
