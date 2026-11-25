import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { encodeRecipeMeta, readLocalCompanionMetaMap } from "./companion-meta";
import {
  isBrowserOnline,
  isNetworkError,
  notifySyncStatusChange,
  readCachedGeminiModelInfo,
  readOfflineActionQueue,
  removeOfflineQueuedAction,
  removeRecipeFromOfflineCache,
  replaceOfflineActionQueue,
  writeCachedGeminiModelInfo,
  type CachedGeminiModelInfo,
  type OfflineQueuedAction,
} from "./offline-store";
import { mergeExtractedRecipe, saveExtractedRecipe, type Recipe } from "./recipes";
import { findDuplicateRecipe } from "./power-features";
import { extractRecipeFn, getActiveGeminiModelInfoFn } from "./sync-server-fns";

let activeFlushPromise: Promise<{ syncedCount: number; failedCount: number }> | null = null;
let swRegistered = false;

export async function registerOfflineServiceWorker(): Promise<void> {
  if (typeof window === "undefined" || swRegistered) return;
  swRegistered = true;
  try {
    if ("serviceWorker" in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.allSettled(registrations.map((reg) => reg.unregister()));
    }
    if ("caches" in window) {
      const keys = await window.caches.keys();
      await Promise.allSettled(
        keys.filter((k) => k.startsWith("syncchef-")).map((k) => window.caches.delete(k)),
      );
    }
  } catch {
    // Non-fatal in environments that disable service workers or CacheStorage
  }
}

export async function syncActiveGeminiModelToCache(options?: {
  forceRefresh?: boolean;
}): Promise<CachedGeminiModelInfo | null> {
  if (typeof window === "undefined") return null;
  const cached = readCachedGeminiModelInfo();
  if (!options?.forceRefresh && cached) {
    const ageMs = Date.now() - new Date(cached.discoveredAt).getTime();
    if (Number.isFinite(ageMs) && ageMs < 30 * 60 * 1000) {
      return cached;
    }
  }
  if (!isBrowserOnline()) return cached;

  try {
    const info = await getActiveGeminiModelInfoFn({
      data: {
        ...(options?.forceRefresh !== undefined ? { forceRefresh: options.forceRefresh } : {}),
      },
    });
    writeCachedGeminiModelInfo(info);
    return info;
  } catch {
    return cached;
  }
}

export async function flushOfflineQueue(
  qc: QueryClient,
  options?: { silent?: boolean },
): Promise<{ syncedCount: number; failedCount: number }> {
  if (typeof window === "undefined" || !isBrowserOnline()) {
    return { syncedCount: 0, failedCount: 0 };
  }
  if (activeFlushPromise) return activeFlushPromise;

  activeFlushPromise = (async () => {
    const queue = await readOfflineActionQueue();
    if (queue.length === 0) {
      return { syncedCount: 0, failedCount: 0 };
    }

    notifySyncStatusChange({ syncing: true });
    let syncedCount = 0;
    let failedCount = 0;
    const remaining: OfflineQueuedAction[] = [];

    for (let idx = 0; idx < queue.length; idx++) {
      const action = queue[idx]!;
      if (!isBrowserOnline()) {
        remaining.push(...queue.slice(idx));
        break;
      }

      try {
        if (action.type === "save_companion_meta") {
          await supabase
            .from("recipes")
            .update({ raw_text: action.encodedRawText })
            .eq("id", action.recipeId)
            .select()
            .maybeSingle();
          syncedCount++;
          await removeOfflineQueuedAction(action.id);
        } else if (action.type === "create_recipe") {
          const existingRecipes = qc.getQueryData<Recipe[]>(["recipes"]) ?? [];
          const dup = findDuplicateRecipe(existingRecipes, {
            url: action.input.source_url,
            title: action.input.title,
          });
          if (dup && !dup.recipe.id.startsWith("offline-")) {
            await mergeExtractedRecipe(dup.recipe, action.input);
          } else {
            await saveExtractedRecipe(action.input);
          }
          await removeRecipeFromOfflineCache(action.tempId);
          syncedCount++;
          await removeOfflineQueuedAction(action.id);
        } else if (action.type === "extract_and_save_url") {
          const res = await extractRecipeFn({
            data: {
              url: action.url,
              ...(action.notes ? { notes: action.notes } : {}),
              ...(action.hintTitle ? { hintTitle: action.hintTitle } : {}),
              ...(action.collectionTag ? { collectionTag: action.collectionTag } : {}),
            },
          });
          if (!res.ok) {
            failedCount++;
            remaining.push(action);
            continue;
          }

          // Preserve any offline tags/journal the user added to the temp placeholder
          const tempMeta = readLocalCompanionMetaMap()[action.tempId];
          let recipeToSave = res.recipe;
          if (tempMeta) {
            recipeToSave = {
              ...res.recipe,
              raw_text: encodeRecipeMeta(res.recipe.raw_text, {
                ...tempMeta,
                tags: Array.from(
                  new Set([
                    ...(res.recipe.smart_tags ?? []),
                    ...(tempMeta.tags ?? []).filter((t) => t.toLowerCase() !== "pending sync"),
                  ]),
                ),
              }),
            };
          }

          const existingRecipes = (qc.getQueryData<Recipe[]>(["recipes"]) ?? []).filter(
            (r) => !r.id.startsWith("offline-"),
          );
          const dup = findDuplicateRecipe(existingRecipes, {
            url: recipeToSave.source_url,
            title: recipeToSave.title,
          });
          if (dup) {
            await mergeExtractedRecipe(dup.recipe, recipeToSave);
          } else {
            await saveExtractedRecipe(recipeToSave);
          }
          await removeRecipeFromOfflineCache(action.tempId);
          syncedCount++;
          await removeOfflineQueuedAction(action.id);
        } else if (action.type === "delete_recipe") {
          if (!action.recipeId.startsWith("offline-")) {
            await supabase.from("recipe_ingredients").delete().eq("recipe_id", action.recipeId);
            await supabase.from("recipes").delete().eq("id", action.recipeId);
          }
          await removeRecipeFromOfflineCache(action.recipeId);
          syncedCount++;
          await removeOfflineQueuedAction(action.id);
        }
      } catch (err) {
        if (isNetworkError(err)) {
          remaining.push(...queue.slice(idx));
          break;
        }
        failedCount++;
        remaining.push(action);
      }
    }

    await replaceOfflineActionQueue(remaining);
    await qc.invalidateQueries({ queryKey: ["recipes"] });
    notifySyncStatusChange({
      syncing: false,
      lastSyncedAt: new Date().toISOString(),
    });

    if (!options?.silent && syncedCount > 0) {
      toast.success(
        `Synced ${syncedCount} offline ${syncedCount === 1 ? "change" : "changes"} to your vault!`,
      );
    }
    return { syncedCount, failedCount };
  })().finally(() => {
    activeFlushPromise = null;
  });

  return activeFlushPromise;
}
