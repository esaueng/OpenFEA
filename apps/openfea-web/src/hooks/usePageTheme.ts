import { useLayoutEffect } from "react";
import type { ThemeMode } from "../workspaceViewTypes";

/** Gives the page behind the app the ground of the theme. public/startup-theme.js sets it before the app is there. */
export function usePageTheme(themeMode: ThemeMode): void {
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = themeMode;
  }, [themeMode]);
}
