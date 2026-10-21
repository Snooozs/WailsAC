import { geist, geistMono } from "@/components/landing/fonts";
import { LandingNav } from "@/components/landing/landing-nav";

/** Nav for every public page except the landing page (which renders LandingNav itself). The nav is
 * fixed, so the spacer keeps page content from starting underneath it. */
export function PublicNav() {
  return (
    <div className={`lp lp-chrome ${geist.variable} ${geistMono.variable}`}>
      <LandingNav accessHref="/shop" />
      <div className="nav-spacer" aria-hidden="true" />
    </div>
  );
}
