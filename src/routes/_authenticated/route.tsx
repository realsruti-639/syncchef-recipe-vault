import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";

export const PENDING_SHARE_STORAGE_KEY = "syncchef_pending_share_search";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async ({ location }) => {
    const { data } = await supabase.auth.getUser();
    if (!data.user) {
      if (typeof window !== "undefined" && location.pathname === "/vault" && location.searchStr) {
        try {
          window.sessionStorage.setItem(PENDING_SHARE_STORAGE_KEY, location.searchStr);
        } catch {
          // ignore storage errors
        }
      }
      throw redirect({ to: "/auth" });
    }
  },
  component: () => <Outlet />,
});
