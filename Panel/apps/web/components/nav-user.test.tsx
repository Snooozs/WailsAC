import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/dashboard",
}));
vi.mock("@/lib/auth-client", () => ({ authClient: { signOut: vi.fn() } }));

import { LanguageProvider } from "@/components/language-provider";
import { SidebarProvider } from "@/components/ui/sidebar";
import { LANGUAGE_STORAGE_KEY, LANGUAGES } from "@/lib/i18n/languages";
import { NavUser } from "./nav-user";

const user = { username: "tester", email: "tester@example.test", isAdmin: false, image: null };

function renderMenu() {
  return render(
    <LanguageProvider>
      <SidebarProvider>
        <NavUser user={user} />
      </SidebarProvider>
    </LanguageProvider>,
  );
}

describe("account menu language entry", () => {
  beforeAll(() => {
    // jsdom has no matchMedia; the sidebar asks it whether this is a phone
    window.matchMedia ??= ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    document.body.innerHTML = "";
  });

  it("offers Language between Account and Sign out, with every language and Automatic", async () => {
    const actor = userEvent.setup();
    renderMenu();
    await actor.click(screen.getByRole("button", { name: /tester/ }));

    const items = (await screen.findAllByRole("menuitem")).map((item) => item.textContent?.trim());
    expect(items).toEqual(["Account", "Language", "Sign out"]);

    await actor.click(screen.getByRole("menuitem", { name: "Language" }));
    const choices = await screen.findAllByRole("menuitemradio");
    expect(choices.map((choice) => choice.textContent?.trim())).toEqual([
      "Automatic",
      ...LANGUAGES.map((language) => language.name),
    ]);
    expect(screen.getByRole("menuitemradio", { name: "Automatic" })).toHaveAttribute("aria-checked", "true");
    // a language is always written in its own language, whatever the panel is set to
    for (const language of LANGUAGES) {
      expect(screen.getByText(language.name)).toHaveAttribute("translate", "no");
    }
  });

  it("stores the picked language and goes back to automatic", async () => {
    // the sub menu ignores the pointer while it opens; jsdom never finishes that transition
    const actor = userEvent.setup({ pointerEventsCheck: 0 });
    renderMenu();
    await actor.click(screen.getByRole("button", { name: /tester/ }));
    await actor.click(await screen.findByRole("menuitem", { name: "Language" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Deutsch" }));
    await waitFor(() => expect(window.localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("de"));

    // a fresh page load reads the stored choice
    cleanup();
    renderMenu();
    await actor.click(screen.getByRole("button", { name: /tester/ }));
    await actor.click(await screen.findByRole("menuitem", { name: /Language|Sprache/ }));
    expect(await screen.findByRole("menuitemradio", { name: "Deutsch" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Automatic|Automatisch/ }));
    await waitFor(() => expect(window.localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBeNull());
  });
});
