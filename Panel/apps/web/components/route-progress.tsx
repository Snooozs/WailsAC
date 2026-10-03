"use client";

import { Suspense, useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";

function RouteProgressContent() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [completing, setCompleting] = useState(false);

  // When the route changes, complete the progress bar. Adjusted during render instead of in an
  // effect, so the finished bar doesn't cost an extra render pass.
  const routeKey = `${pathname}?${searchParams.toString()}`;
  const [settledRoute, setSettledRoute] = useState(routeKey);
  if (routeKey !== settledRoute) {
    setSettledRoute(routeKey);
    if (loading) {
      setProgress(100);
      setCompleting(true);
    }
  }

  useEffect(() => {
    if (!completing) return;
    const timer = setTimeout(() => {
      setLoading(false);
      setProgress(0);
      setCompleting(false);
    }, 300);
    return () => clearTimeout(timer);
  }, [completing]);

  // Intercept click on internal links
  useEffect(() => {
    const handleAnchorClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const anchor = target?.closest("a");
      if (!anchor) return;

      const href = anchor.getAttribute("href");
      if (!href) return;

      // Ignore external links, downloads, new tabs, and hashes
      if (
        href.startsWith("http://") ||
        href.startsWith("https://") ||
        href.startsWith("mailto:") ||
        href.startsWith("#") ||
        anchor.target === "_blank" ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }

      // If clicking current path, ignore
      const current = window.location.pathname + window.location.search;
      if (href === current) return;

      setLoading(true);
      setProgress(25);
    };

    document.addEventListener("click", handleAnchorClick, { capture: true });
    return () => {
      document.removeEventListener("click", handleAnchorClick, { capture: true });
    };
  }, []);

  // Animate progress smoothly while loading
  useEffect(() => {
    if (!loading) return;

    const t1 = setTimeout(() => setProgress(65), 150);
    const t2 = setTimeout(() => setProgress(85), 450);

    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [loading]);

  if (!loading && progress === 0) return null;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-x-0 top-0 z-[9999] h-0.5 bg-transparent"
    >
      <div
        className="h-full bg-primary shadow-[0_0_8px_var(--primary)] transition-all duration-300 ease-out"
        style={{
          width: `${progress}%`,
          opacity: progress === 100 ? 0 : 1,
          transitionProperty: "width, opacity",
        }}
      />
    </div>
  );
}

export function RouteProgress() {
  return (
    <Suspense fallback={null}>
      <RouteProgressContent />
    </Suspense>
  );
}
