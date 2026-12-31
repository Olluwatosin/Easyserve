"use client";

import { useLayoutEffect } from "react";
import { useRouter } from "next/navigation";
import { getRoleHome } from "@/components/AuthGuard";
import { useAuthStore } from "@/stores/auth";

/**
 * Sends anybody already signed in to their own screen.
 *
 * The installed app opens at "/", so staff pass through here every shift. The
 * homepage hides itself while `data-signed-in` is set. The page's inline script
 * sets it before first paint; this keeps it right on in-app navigation, where
 * that script does not run again.
 */
export default function SignedInRedirect() {
  const router = useRouter();
  const { user, fetchMe } = useAuthStore();

  useLayoutEffect(() => {
    const root = document.documentElement;
    const signedIn = Boolean(localStorage.getItem("access_token"));
    root.toggleAttribute("data-signed-in", signedIn);
    if (!signedIn) return;

    if (user) {
      router.replace(getRoleHome(user.role));
    } else {
      fetchMe().then(() => {
        const me = useAuthStore.getState().user;
        router.replace(me ? getRoleHome(me.role) : "/login");
      });
    }
    return () => root.removeAttribute("data-signed-in");
    // Once, on arrival: signing in happens on another page.
  }, []);

  return null;
}
