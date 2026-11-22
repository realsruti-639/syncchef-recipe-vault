import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { detectPlatform, PLATFORM_LABEL } from "@/lib/recipes";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

export function ImportDialog() {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const platform = detectPlatform(url);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!platform) { toast.error("Paste an Instagram, YouTube or Pinterest link"); return; }
    setBusy(true);
    const { data: u } = await supabase.auth.getUser();
    const { error } = await supabase.from("recipes").insert({
      user_id: u.user?.id ?? null, source_url: url.trim(), platform, title: title.trim() || "Untitled recipe", sync_status: "pending",
    });
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    toast.success("Saved to your vault");
    qc.invalidateQueries({ queryKey: ["recipes"] });
    setUrl(""); setTitle(""); setOpen(false);
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button className="shrink-0 rounded-full"><Plus /> <span className="hidden sm:inline">Sync / Import</span></Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="font-display text-2xl">Import a recipe video</DialogTitle>
          <DialogDescription>Paste a link from Instagram Reels, YouTube Shorts or Pinterest.</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="url">Video link</Label>
            <Input id="url" required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.instagram.com/reel/…" />
            {url && <p className="text-xs text-muted-foreground">{platform ? `Detected: ${PLATFORM_LABEL[platform]}` : "Not a supported link yet"}</p>}
          </div>
          <div className="space-y-2">
            <Label htmlFor="title">Dish name (optional)</Label>
            <Input id="title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Garlic butter shrimp" />
          </div>
          <Button type="submit" disabled={busy} className="w-full rounded-full">{busy ? "Saving…" : "Save to vault"}</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
