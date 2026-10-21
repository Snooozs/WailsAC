import { useEffect } from "react";

import * as api from "@/lib/api/client";
import { SCREENSHOT_LEASE_SECONDS } from "@/lib/types";

/**
 * Keeps the resource taking screenshots while a page that shows them is open and visible. The
 * lease is renewed at half its length, so one lost request does not stop the capture, and it is
 * simply not renewed when the tab is hidden or closed: the resource stops by itself.
 */
export function useScreenshotLease(licenseId: string, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    const renew = () => {
      if (document.visibilityState !== "visible") return;
      api.renewScreenshotLease(licenseId).catch(() => {
        // A server that is offline or too old for screenshots is not an error worth showing.
      });
    };
    renew();
    const timer = window.setInterval(renew, (SCREENSHOT_LEASE_SECONDS * 1000) / 2);
    document.addEventListener("visibilitychange", renew);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", renew);
    };
  }, [licenseId, enabled]);
}
