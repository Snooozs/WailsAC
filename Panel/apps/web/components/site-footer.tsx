import { geist, geistMono } from "@/components/landing/fonts";
import { LandingFooter } from "@/components/landing/landing-footer";

export function SiteFooter() {
  return (
    <div className={`lp lp-chrome ${geist.variable} ${geistMono.variable}`}>
      <LandingFooter accessHref="/shop" />
    </div>
  );
}
