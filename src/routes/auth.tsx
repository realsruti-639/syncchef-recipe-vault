import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Logo } from "@/components/Logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const Route = createFileRoute("/auth")({
  head: () => ({
    meta: [
      { title: "Sign in — SyncChef" },
      { name: "description", content: "Sign in to your SyncChef recipe vault." },
      { property: "og:title", content: "Sign in — SyncChef" },
      { property: "og:description", content: "Sign in to your SyncChef recipe vault." },
    ],
  }),
  component: AuthPage,
});

function AuthPage() {
  const [mode, setMode] = useState<"in" | "up">("in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  function goAfterAuth() {
    if (typeof window !== "undefined") {
      try {
        const pending = window.sessionStorage.getItem("syncchef_pending_share_search");
        if (pending) {
          window.sessionStorage.removeItem("syncchef_pending_share_search");
          const params = new URLSearchParams(pending);
          navigate({
            to: "/vault",
            search: {
              ...(params.get("share_url")
                ? { share_url: params.get("share_url") ?? undefined }
                : {}),
              ...(params.get("share_text")
                ? { share_text: params.get("share_text") ?? undefined }
                : {}),
              ...(params.get("share_title")
                ? { share_title: params.get("share_title") ?? undefined }
                : {}),
            },
          });
          return;
        }
      } catch {
        // ignore storage errors
      }
    }
    navigate({ to: "/vault" });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    if (mode === "in") {
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      setBusy(false);
      if (error) {
        toast.error(error.message);
        return;
      }
      goAfterAuth();
    } else {
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: { emailRedirectTo: window.location.origin },
      });
      setBusy(false);
      if (error) {
        toast.error(error.message);
        return;
      }
      if (data.session) goAfterAuth();
      else {
        toast.success("Check your email to confirm your account.");
        setMode("in");
      }
    }
  }

  return (
    <div className="grid min-h-screen place-items-center px-4">
      <div className="w-full max-w-sm space-y-8">
        <div className="flex justify-center">
          <Logo />
        </div>
        <div className="rounded-3xl border bg-card p-8 shadow-lift">
          <h1 className="text-3xl font-semibold">
            {mode === "in" ? "Welcome back" : "Create your vault"}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Every recipe video you save, in one place.
          </p>
          <form onSubmit={submit} className="mt-6 space-y-4">
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="pw">Password</Label>
              <Input
                id="pw"
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            <Button type="submit" disabled={busy} className="w-full rounded-full">
              {busy ? "…" : mode === "in" ? "Sign in" : "Sign up"}
            </Button>
          </form>
          <button
            onClick={() => setMode(mode === "in" ? "up" : "in")}
            className="mt-4 w-full text-center text-sm text-muted-foreground hover:text-primary"
          >
            {mode === "in" ? "New here? Create an account" : "Already have an account? Sign in"}
          </button>
        </div>
      </div>
    </div>
  );
}
