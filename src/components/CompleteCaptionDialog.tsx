import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Camera,
  ExternalLink,
  FileText,
  ImagePlus,
  Loader2,
  Sparkles,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { updateRecipeAfterReExtract, type Recipe } from "@/lib/recipes";
import { getResolvedRecipeMeta } from "@/lib/companion-meta";
import { readAndCompressScreenshot, type QueuedScreenshotItem } from "@/lib/screenshot-utils";
import { extractRecipeFn, extractRecipeFromScreenshotsFn } from "@/lib/sync-server-fns";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

export function CompleteCaptionDialog({
  recipe,
  open,
  onOpenChange,
}: {
  recipe: Recipe;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const qc = useQueryClient();
  const meta = getResolvedRecipeMeta(recipe);
  const defaultCollection =
    meta.tags?.find(
      (t) => t.toLowerCase() !== "quick link" && t.toLowerCase() !== "needs caption",
    ) ??
    recipe.cuisine.find((c) => c.toLowerCase() !== "quick link") ??
    "";

  const [tab, setTab] = useState<"caption" | "screenshot">("caption");
  const [captionText, setCaptionText] = useState("");
  const [notesText, setNotesText] = useState("");
  const [hintTitle, setHintTitle] = useState(
    /^instagram reel \(/i.test(recipe.title) ? "" : recipe.title,
  );
  const [screenshots, setScreenshots] = useState<QueuedScreenshotItem[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function handleFilesAdded(files: FileList | File[]) {
    const imgs = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (imgs.length === 0) {
      toast.error("Please select valid image files (PNG, JPG, WebP).");
      return;
    }
    const slots = Math.max(0, 6 - screenshots.length);
    if (slots === 0) {
      toast.info("You can attach up to 6 screenshots.");
      return;
    }
    setError(null);
    try {
      const processed = await Promise.all(
        imgs.slice(0, slots).map((f) => readAndCompressScreenshot(f)),
      );
      setScreenshots((prev) => [...prev, ...processed].slice(0, 6));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not read selected screenshots.");
    }
  }

  function applyUpdatedRecipe(updated: Recipe) {
    qc.setQueryData<Recipe[]>(["recipes"], (prev = []) =>
      prev.map((r) => (r.id === updated.id ? updated : r)),
    );
    qc.setQueryData<Recipe | null>(["recipes", updated.id], updated);
    void qc.invalidateQueries({ queryKey: ["recipes"] });
  }

  async function handleExtractFromCaption(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!captionText.trim()) {
      setError("Paste the Instagram caption, ingredients, or recipe notes first.");
      return;
    }
    setBusy(true);
    try {
      const res = await extractRecipeFn({
        data: {
          url: recipe.source_url,
          notes: captionText.trim(),
          ...(hintTitle.trim() ? { hintTitle: hintTitle.trim() } : {}),
          ...(defaultCollection ? { collectionTag: defaultCollection } : {}),
        },
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      const updated = await updateRecipeAfterReExtract(recipe, res.recipe);
      applyUpdatedRecipe(updated);
      toast.success(`Extracted "${updated.title}" and saved to your vault!`);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to extract recipe.");
    } finally {
      setBusy(false);
    }
  }

  async function handleExtractFromScreenshots(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (screenshots.length === 0) {
      setError("Upload at least 1 recipe screenshot first.");
      return;
    }
    setBusy(true);
    try {
      const res = await extractRecipeFromScreenshotsFn({
        data: {
          images: screenshots.map((s) => ({
            mimeType: s.mimeType,
            base64Data: s.base64Data,
          })),
          platformSource: recipe.platform === "pinterest" ? "pinterest" : "instagram",
          sourceUrl: recipe.source_url,
          ...(hintTitle.trim() ? { hintTitle: hintTitle.trim() } : {}),
          ...(notesText.trim() ? { notes: notesText.trim() } : {}),
          ...(defaultCollection ? { collectionTag: defaultCollection } : {}),
        },
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      const updated = await updateRecipeAfterReExtract(recipe, res.recipe);
      applyUpdatedRecipe(updated);
      toast.success(`Extracted "${updated.title}" from screenshots!`);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to extract from screenshots.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && busy) return;
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="font-display text-xl">
            Complete Recipe: Caption or Screenshot
          </DialogTitle>
          <DialogDescription className="flex flex-wrap items-center gap-2 pt-1">
            <span>
              Open the post, copy the recipe text or take a screenshot, and extract it cleanly.
            </span>
            <a
              href={recipe.source_url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
            >
              Open on {recipe.platform === "pinterest" ? "Pinterest" : "Instagram"}
              <ExternalLink className="size-3" />
            </a>
          </DialogDescription>
        </DialogHeader>

        <Tabs
          value={tab}
          onValueChange={(v) => {
            setTab(v as "caption" | "screenshot");
            setError(null);
          }}
          className="mt-1"
        >
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="caption" disabled={busy} className="gap-1.5 text-xs">
              <FileText className="size-3.5" />
              Paste Caption
            </TabsTrigger>
            <TabsTrigger value="screenshot" disabled={busy} className="gap-1.5 text-xs">
              <Camera className="size-3.5" />
              Upload Screenshot
            </TabsTrigger>
          </TabsList>

          <TabsContent value="caption" className="mt-4">
            <form onSubmit={handleExtractFromCaption} className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor={`cap-title-${recipe.id}`} className="text-xs font-semibold">
                  Dish Name <span className="font-normal text-muted-foreground">(optional)</span>
                </Label>
                <Input
                  id={`cap-title-${recipe.id}`}
                  value={hintTitle}
                  onChange={(e) => setHintTitle(e.target.value)}
                  placeholder="e.g. Garlic Butter Chicken"
                  className="h-9 text-sm"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={`cap-text-${recipe.id}`} className="text-xs font-semibold">
                  Instagram Caption / Recipe Notes
                </Label>
                <Textarea
                  id={`cap-text-${recipe.id}`}
                  rows={5}
                  required
                  value={captionText}
                  onChange={(e) => {
                    setCaptionText(e.target.value);
                    setError(null);
                  }}
                  placeholder="Paste the full caption, ingredients, and instructions here..."
                />
              </div>

              {error && (
                <div className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
                  <AlertCircle className="mt-0.5 size-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <Button type="submit" disabled={busy} className="w-full rounded-full">
                {busy ? (
                  <>
                    <Loader2 className="animate-spin" />
                    Extracting full recipe…
                  </>
                ) : (
                  <>
                    <Sparkles />
                    Extract &amp; Complete Recipe
                  </>
                )}
              </Button>
            </form>
          </TabsContent>

          <TabsContent value="screenshot" className="mt-4">
            <form onSubmit={handleExtractFromScreenshots} className="space-y-3">
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  if (e.dataTransfer.files?.length) void handleFilesAdded(e.dataTransfer.files);
                }}
                onClick={() => fileRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    fileRef.current?.click();
                  }
                }}
                className={cn(
                  "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed p-5 text-center transition",
                  dragOver
                    ? "border-primary bg-terracotta-soft/50"
                    : "border-border bg-secondary/40 hover:border-primary/60",
                )}
              >
                <ImagePlus className="size-7 text-primary" />
                <div className="text-sm font-medium">
                  Drop 1–6 recipe screenshots here, or click to select
                </div>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) void handleFilesAdded(e.target.files);
                    e.target.value = "";
                  }}
                />
              </div>

              {screenshots.length > 0 && (
                <div className="grid grid-cols-3 gap-2">
                  {screenshots.map((shot) => (
                    <div
                      key={shot.id}
                      className="group relative aspect-square overflow-hidden rounded-xl border bg-muted"
                    >
                      <img
                        src={shot.previewUrl}
                        alt={shot.fileName}
                        className="size-full object-cover"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setScreenshots((prev) => prev.filter((s) => s.id !== shot.id))
                        }
                        aria-label={`Remove ${shot.fileName}`}
                        className="absolute right-1 top-1 grid size-6 place-items-center rounded-full bg-background/90 text-foreground shadow-sm"
                      >
                        <X className="size-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor={`shot-notes-${recipe.id}`} className="text-xs font-semibold">
                  Extra Notes <span className="font-normal text-muted-foreground">(optional)</span>
                </Label>
                <Textarea
                  id={`shot-notes-${recipe.id}`}
                  rows={2}
                  value={notesText}
                  onChange={(e) => setNotesText(e.target.value)}
                  placeholder="Optional extra context not shown in the image..."
                />
              </div>

              {error && (
                <div className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
                  <AlertCircle className="mt-0.5 size-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <Button
                type="submit"
                disabled={busy || screenshots.length === 0}
                className="w-full rounded-full"
              >
                {busy ? (
                  <>
                    <Loader2 className="animate-spin" />
                    Reading screenshot…
                  </>
                ) : (
                  <>
                    <Camera />
                    Extract from {screenshots.length || ""}{" "}
                    {screenshots.length === 1 ? "Screenshot" : "Screenshots"}
                  </>
                )}
              </Button>
            </form>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
