import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Logo } from "@/components/Logo";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "SyncChef — Your cross-platform recipe vault" },
      {
        name: "description",
        content:
          "Save recipe videos from Instagram Reels, YouTube Shorts and Pinterest into one searchable vault.",
      },
      { property: "og:title", content: "SyncChef — Your cross-platform recipe vault" },
      {
        property: "og:description",
        content:
          "Save recipe videos from Instagram, YouTube and Pinterest into one searchable vault.",
      },
    ],
  }),
  component: Index,
});

function Index() {
  const navigate = useNavigate();
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      if (data.session) navigate({ to: "/vault", replace: true });
    });
  }, [navigate]);

  return (
    <div className="flex min-h-screen flex-col">
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between px-6 py-5">
        <Logo />
        <Button asChild variant="ghost" className="rounded-full">
          <Link to="/auth">Sign in</Link>
        </Button>
      </header>
      <main className="mx-auto flex max-w-3xl flex-1 flex-col items-center justify-center px-6 text-center">
        <span className="rounded-full bg-sage-soft px-4 py-1 text-sm font-medium text-accent">
          Instagram · YouTube · Pinterest
        </span>
        <h1 className="mt-6 text-5xl font-semibold leading-[1.05] sm:text-7xl">
          Every recipe you saved, <em className="text-primary">finally in one place.</em>
        </h1>
        <p className="mt-6 max-w-xl text-lg text-muted-foreground">
          Import reels and shorts, search by ingredient, and cook step by step with big,
          kitchen-friendly text.
        </p>
        <Button asChild size="lg" className="mt-10 rounded-full px-8">
          <Link to="/auth">Open your vault</Link>
        </Button>
      </main>
    </div>
  );
}
