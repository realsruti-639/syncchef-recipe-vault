import { useEffect, useState } from "react";
import { getRecipeCreatorName, getResolvedRecipeMeta } from "./companion-meta";
import type { Recipe } from "./recipes";
import { extractVisualDonenessCues } from "./power-features";

export interface CustomCookbook {
  id: string;
  name: string;
  description?: string | undefined;
  recipeIds: string[];
  createdAt: string;
  updatedAt: string;
}

const COOKBOOKS_STORAGE_KEY = "syncchef_custom_cookbooks_v1";
export const COOKBOOKS_CHANGE_EVENT = "syncchef:cookbooks-updated";

export const COOKBOOK_PRESETS = [
  "Late Night Cravings",
  "Weekend Projects",
  "15-Min Weeknight Staples",
  "Party & Potluck Hits",
] as const;

export function readCustomCookbooks(): CustomCookbook[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(COOKBOOKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is CustomCookbook =>
        Boolean(item && typeof item.id === "string" && typeof item.name === "string"),
      )
      .map((item) => ({
        ...item,
        recipeIds: Array.isArray(item.recipeIds)
          ? Array.from(new Set(item.recipeIds.filter((id): id is string => typeof id === "string")))
          : [],
      }));
  } catch {
    return [];
  }
}

export function writeCustomCookbooks(cookbooks: CustomCookbook[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(COOKBOOKS_STORAGE_KEY, JSON.stringify(cookbooks));
    window.dispatchEvent(new CustomEvent(COOKBOOKS_CHANGE_EVENT));
  } catch {
    // ignore storage errors
  }
}

export function createCookbook(input: {
  name: string;
  description?: string | undefined;
  recipeIds?: string[] | undefined;
}): CustomCookbook {
  const now = new Date().toISOString();
  const trimmedName = input.name.trim().slice(0, 60) || "Untitled Cookbook";
  const trimmedDesc = input.description?.trim().slice(0, 180) || undefined;
  const book: CustomCookbook = {
    id: `cb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: trimmedName,
    ...(trimmedDesc ? { description: trimmedDesc } : {}),
    recipeIds: Array.from(new Set(input.recipeIds ?? [])),
    createdAt: now,
    updatedAt: now,
  };
  const current = readCustomCookbooks();
  writeCustomCookbooks([book, ...current]);
  return book;
}

export function updateCookbookDetails(
  cookbookId: string,
  patch: { name?: string | undefined; description?: string | undefined },
): CustomCookbook[] {
  const current = readCustomCookbooks();
  const next = current.map((book) => {
    if (book.id !== cookbookId) return book;
    const nextName =
      patch.name !== undefined ? patch.name.trim().slice(0, 60) || book.name : book.name;
    const nextDesc =
      patch.description !== undefined
        ? patch.description.trim().slice(0, 180) || undefined
        : book.description;
    return {
      ...book,
      name: nextName,
      ...(nextDesc ? { description: nextDesc } : { description: undefined }),
      updatedAt: new Date().toISOString(),
    };
  });
  writeCustomCookbooks(next);
  return next;
}

export function deleteCookbook(cookbookId: string): CustomCookbook[] {
  const next = readCustomCookbooks().filter((book) => book.id !== cookbookId);
  writeCustomCookbooks(next);
  return next;
}

export function toggleRecipeInCookbookList(
  cookbooks: CustomCookbook[],
  cookbookId: string,
  recipeId: string,
): { cookbooks: CustomCookbook[]; added: boolean } {
  let added = false;
  const next = cookbooks.map((book) => {
    if (book.id !== cookbookId) return book;
    const exists = book.recipeIds.includes(recipeId);
    added = !exists;
    return {
      ...book,
      recipeIds: exists
        ? book.recipeIds.filter((id) => id !== recipeId)
        : [...book.recipeIds, recipeId],
      updatedAt: new Date().toISOString(),
    };
  });
  return { cookbooks: next, added };
}

export function toggleRecipeInCookbook(cookbookId: string, recipeId: string): boolean {
  const current = readCustomCookbooks();
  const { cookbooks, added } = toggleRecipeInCookbookList(current, cookbookId, recipeId);
  writeCustomCookbooks(cookbooks);
  return added;
}

export function addRecipesToCookbook(cookbookId: string, recipeIds: string[]): CustomCookbook[] {
  const current = readCustomCookbooks();
  const next = current.map((book) => {
    if (book.id !== cookbookId) return book;
    const merged = Array.from(new Set([...book.recipeIds, ...recipeIds]));
    return {
      ...book,
      recipeIds: merged,
      updatedAt: new Date().toISOString(),
    };
  });
  writeCustomCookbooks(next);
  return next;
}

export function useCustomCookbooks() {
  const [cookbooks, setCookbooks] = useState<CustomCookbook[]>(() => readCustomCookbooks());

  useEffect(() => {
    const sync = () => setCookbooks(readCustomCookbooks());
    sync();
    window.addEventListener(COOKBOOKS_CHANGE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(COOKBOOKS_CHANGE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  return {
    cookbooks,
    createCookbook,
    updateCookbookDetails,
    deleteCookbook,
    toggleRecipeInCookbook,
    addRecipesToCookbook,
  };
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildPrintableCookbookHtml(params: {
  title: string;
  subtitle?: string | undefined;
  recipes: Recipe[];
  includePhotos?: boolean | undefined;
  includeNotes?: boolean | undefined;
  includeMacros?: boolean | undefined;
}): string {
  const includePhotos = params.includePhotos ?? true;
  const includeNotes = params.includeNotes ?? true;
  const includeMacros = params.includeMacros ?? true;
  const dateStr = new Date().toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  const tocHtml =
    params.recipes.length > 1
      ? `
    <section class="cover-page">
      <div class="cover-badge">SyncChef Kitchen Edition</div>
      <h1>${escapeHtml(params.title)}</h1>
      ${params.subtitle ? `<p class="cover-subtitle">${escapeHtml(params.subtitle)}</p>` : ""}
      <div class="cover-meta">${params.recipes.length} Curated Recipes · Printed ${escapeHtml(dateStr)}</div>
      <div class="toc-box">
        <h2>Table of Contents</h2>
        <ol class="toc-list">
          ${params.recipes
            .map((r, i) => {
              const creator = getRecipeCreatorName(r);
              return `<li><span class="toc-num">${String(i + 1).padStart(2, "0")}</span><span class="toc-title">${escapeHtml(r.title)}</span><span class="toc-dots"></span><span class="toc-right">${escapeHtml(creator || (r.prep_time_minutes ? `${r.prep_time_minutes} min` : r.platform))}</span></li>`;
            })
            .join("")}
        </ol>
      </div>
    </section>
  `
      : "";

  const recipesHtml = params.recipes
    .map((r, idx) => {
      const meta = getResolvedRecipeMeta(r);
      const creator = getRecipeCreatorName(r);
      const steps = Array.isArray(r.instructions) ? r.instructions.map(String) : [];
      const metaLine = [
        r.cuisine.join(" · "),
        r.prep_time_minutes != null ? `${r.prep_time_minutes} min` : null,
        r.difficulty,
        creator ? `By ${creator}` : null,
      ]
        .filter(Boolean)
        .join("  •  ");

      return `
      <article class="recipe-page">
        <header class="recipe-header">
          <div class="recipe-kicker">Recipe ${String(idx + 1).padStart(2, "0")} · ${escapeHtml(r.platform.toUpperCase())}</div>
          <h2>${escapeHtml(r.title)}</h2>
          ${metaLine ? `<div class="recipe-meta">${escapeHtml(metaLine)}</div>` : ""}
          ${r.flavor_profile ? `<p class="flavor-quote">“${escapeHtml(r.flavor_profile)}”</p>` : ""}
        </header>

        ${
          includePhotos && r.thumbnail_url
            ? `<div class="photo-wrap"><img src="${escapeHtml(r.thumbnail_url)}" alt="${escapeHtml(r.title)}" referrerpolicy="no-referrer" /></div>`
            : ""
        }

        ${
          includeMacros && meta.nutrition
            ? `<div class="macros-bar">
                <span><strong>${meta.nutrition.calories}</strong> kcal</span>
                <span><strong>${meta.nutrition.protein_g}g</strong> Protein</span>
                <span><strong>${meta.nutrition.carbs_g}g</strong> Carbs</span>
                <span><strong>${meta.nutrition.fat_g}g</strong> Fat</span>
                <span class="servings">(${meta.nutrition.servings} servings)</span>
              </div>`
            : ""
        }

        <div class="recipe-columns">
          <section class="ingredients-col">
            <h3>Ingredients</h3>
            <ul>
              ${r.recipe_ingredients
                .map((ing) => `<li><span class="box">☐</span> ${escapeHtml(ing.display_text)}</li>`)
                .join("")}
            </ul>
          </section>

          <section class="steps-col">
            <h3>Method</h3>
            <ol>
              ${steps
                .map((s) => {
                  const cues = extractVisualDonenessCues(s);
                  return `<li>
                    <div>${escapeHtml(s)}</div>
                    ${
                      cues.length > 0
                        ? `<div class="cue-note">Chef’s Visual Cue: ${escapeHtml(cues.join(" · "))}</div>`
                        : ""
                    }
                  </li>`;
                })
                .join("")}
            </ol>
          </section>
        </div>

        ${
          includeNotes && meta.journal?.notes
            ? `<div class="kitchen-notes">
                <strong>My Kitchen Notes:</strong> ${escapeHtml(meta.journal.notes)}
              </div>`
            : ""
        }
      </article>
    `;
    })
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(params.title)} — SyncChef Cookbook</title>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;700&family=Fraunces:opsz,wght@9..144,500;9..144,700&display=swap');
    * { box-sizing: border-box; }
    body { margin: 0; padding: 32px; background: #faf6f0; color: #2a211b; font-family: 'DM Sans', system-ui, sans-serif; line-height: 1.55; }
    .book { max-width: 820px; margin: 0 auto; }
    .cover-page, .recipe-page { background: #fffdf9; border: 1px solid #eadfd3; border-radius: 18px; padding: 36px; margin-bottom: 28px; page-break-after: always; break-after: page; }
    .recipe-page:last-child { page-break-after: auto; break-after: auto; }
    .cover-page { text-align: center; padding: 52px 40px; }
    .cover-badge { display: inline-block; font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase; color: #b9532b; font-weight: 700; border-bottom: 1px solid #e6c6b8; padding-bottom: 6px; margin-bottom: 16px; }
    h1, h2, h3 { font-family: 'Fraunces', Georgia, serif; margin: 0; color: #221914; }
    .cover-page h1 { font-size: 38px; line-height: 1.15; }
    .cover-subtitle { color: #6a5a4e; font-size: 15px; max-width: 480px; margin: 12px auto 0; }
    .cover-meta { margin-top: 16px; font-size: 12px; color: #7e6d61; }
    .toc-box { margin-top: 34px; text-align: left; border-top: 1px dashed #e2d5c7; padding-top: 22px; }
    .toc-box h2 { font-size: 18px; margin-bottom: 12px; }
    .toc-list { list-style: none; padding: 0; margin: 0; }
    .toc-list li { display: flex; align-items: baseline; gap: 8px; padding: 6px 0; font-size: 13px; }
    .toc-num { font-weight: 700; color: #b9532b; width: 24px; }
    .toc-title { font-weight: 600; }
    .toc-dots { flex: 1; border-bottom: 1px dotted #d7c7b8; }
    .toc-right { color: #7e6d61; font-size: 12px; }
    .recipe-kicker { font-size: 11px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: #4b7054; margin-bottom: 6px; }
    .recipe-header h2 { font-size: 28px; line-height: 1.2; }
    .recipe-meta { margin-top: 8px; font-size: 12px; color: #6a5a4e; }
    .flavor-quote { margin: 10px 0 0; font-family: 'Fraunces', Georgia, serif; font-style: italic; color: #5b4c42; font-size: 15px; }
    .photo-wrap { margin-top: 18px; border-radius: 12px; overflow: hidden; max-height: 260px; }
    .photo-wrap img { width: 100%; height: 260px; object-fit: cover; display: block; }
    .macros-bar { margin-top: 14px; display: flex; flex-wrap: wrap; gap: 14px; padding: 10px 14px; background: #f6efe6; border-radius: 10px; font-size: 12px; }
    .macros-bar .servings { color: #6a5a4e; margin-left: auto; }
    .recipe-columns { display: grid; grid-template-columns: 1fr 1.45fr; gap: 26px; margin-top: 22px; }
    .recipe-columns h3 { font-size: 17px; border-bottom: 1px solid #eadfd3; padding-bottom: 6px; margin-bottom: 10px; }
    .ingredients-col ul { list-style: none; padding: 0; margin: 0; font-size: 13px; }
    .ingredients-col li { padding: 4px 0; border-bottom: 1px dashed #f0e6da; }
    .box { color: #b9532b; margin-right: 4px; }
    .steps-col ol { padding-left: 18px; margin: 0; font-size: 13.5px; }
    .steps-col li { margin-bottom: 10px; break-inside: avoid; }
    .cue-note { margin-top: 4px; display: inline-block; background: #fdf3dc; border: 1px solid #ecd29a; color: #7b4e12; font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px; }
    .kitchen-notes { margin-top: 18px; padding: 12px 14px; background: #f4f7f2; border: 1px solid #d5e2d2; border-radius: 10px; font-size: 12.5px; }
    @media print {
      body { background: #ffffff; padding: 0; }
      .cover-page, .recipe-page { border: none; border-radius: 0; margin: 0; padding: 16px; }
    }
  </style>
</head>
<body>
  <main class="book">
    ${tocHtml}
    ${recipesHtml}
  </main>
</body>
</html>`;
}
