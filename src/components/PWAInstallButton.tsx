import { useEffect, useState } from "react";
import { Download, Share } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

export function PWAInstallButton() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  useEffect(() => {
    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsInstalled(standalone);

    const ua = window.navigator.userAgent.toLowerCase();
    setIsIOS(/iphone|ipad|ipod/.test(ua));

    const onBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (isInstalled) return null;

  async function handleInstall() {
    if (!deferredPrompt) return;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === "accepted") {
      setIsInstalled(true);
      setDeferredPrompt(null);
    }
  }

  if (deferredPrompt) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={handleInstall}
        className="hidden shrink-0 rounded-full sm:inline-flex"
        title="Install SyncChef app for 1-tap Share menu support"
      >
        <Download className="size-4" />
        <span>Install App</span>
      </Button>
    );
  }

  if (isIOS) {
    return (
      <>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setShowIOSGuide(true)}
          className="hidden shrink-0 rounded-full sm:inline-flex"
        >
          <Share className="size-4" />
          <span>Install</span>
        </Button>
        <Dialog open={showIOSGuide} onOpenChange={setShowIOSGuide}>
          <DialogContent className="sm:max-w-sm">
            <DialogHeader>
              <DialogTitle className="font-display text-xl">Install SyncChef</DialogTitle>
              <DialogDescription>
                Add SyncChef to your Home Screen for full-screen cooking mode.
              </DialogDescription>
            </DialogHeader>
            <ol className="space-y-2 text-sm text-muted-foreground">
              <li>
                1. Tap the <strong>Share</strong> button in Safari&apos;s toolbar.
              </li>
              <li>
                2. Scroll down and tap <strong>Add to Home Screen</strong>.
              </li>
            </ol>
            <Button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              className="w-full rounded-full"
            >
              Got it
            </Button>
          </DialogContent>
        </Dialog>
      </>
    );
  }

  return null;
}
