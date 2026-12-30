import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import { AuthProvider } from "@/lib/auth/provider";
import { PreviewHostBridge } from "@/components/preview-host-bridge";
import { useSyncThemeAndDensity } from "@/lib/theme-sync";
import { STORAGE_KEY } from "@/lib/preferences-store";
import bodyFont from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2?url";
import displayFont from "@fontsource/instrument-serif/files/instrument-serif-latin-400-normal.woff2?url";
import appCss from "../styles.css?url";

const APP_NAME = "Velo";

// No `beforeLoad` here on purpose. It used to fetch a session user into route
// context, but nothing ever read it — and unlike `loader`, `beforeLoad` has no
// staleness gate, so as an ancestor of every route it blocked each navigation
// (and every SSR render) on a server round-trip whose result was discarded.
// Auth state comes from `useCurrentUserState()` instead.
export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content" },
      { title: APP_NAME },
      {
        name: "description",
        content: "Save YouTube videos and audio — search, pick a quality, keep a local history.",
      },
      { name: "theme-color", content: "#0e0e10" },
      { name: "color-scheme", content: "dark light" },
    ],
    links: [
      ...[bodyFont, displayFont].map((href) => ({
        rel: "preload", href, as: "font", type: "font/woff2", crossOrigin: "anonymous" as const,
      })),
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      { rel: "stylesheet", href: appCss },
      { rel: "manifest", href: "/__grok/manifest.webmanifest" },
      { rel: "apple-touch-icon", href: "/__grok/icon-180.png" },
    ],
  }),
  component: Root,
});

function Root() {
  useSyncThemeAndDensity();
  return (
    <html lang="en" className="antialiased" suppressHydrationWarning>
      <head suppressHydrationWarning>
        <HeadContent />
        <script dangerouslySetInnerHTML={{ __html: `try {
          const prefs = JSON.parse(localStorage.getItem("${STORAGE_KEY}"));
          if (prefs?.theme === "light" || (prefs?.theme === "system" && matchMedia("(prefers-color-scheme: light)").matches)) {
            document.documentElement.dataset.theme = "light";
          }
          if (prefs?.theme === "landscape") document.documentElement.setAttribute("data-landscape", "");
          if (prefs?.reducedMotion === true) document.documentElement.dataset.motion = "reduced";
        } catch {}` }} />
      </head>
      <body className="min-h-dvh bg-bg text-fg font-sans" suppressHydrationWarning>
        <PreviewHostBridge />
        <AuthProvider>
          <Outlet />
        </AuthProvider>
        <Scripts />
      </body>
    </html>
  );
}
