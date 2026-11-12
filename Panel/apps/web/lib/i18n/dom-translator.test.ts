import { afterEach, describe, expect, it } from "vitest";

import { DomTranslator, compileDictionary, translateText } from "./dom-translator";

const GERMAN = {
  Account: "Konto",
  "Sign out": "Abmelden",
  Language: "Sprache",
  Online: "Online!",
  "players online": "Spieler online",
  "Search players": "Spieler suchen",
  "Kick {0}": "{0} kicken",
  "Showing the {0} most recent.": "Die {0} neuesten werden gezeigt.",
  "{0} needs at least one entry in {1}.": "{0} braucht mindestens einen Eintrag in {1}.",
};

let translator: DomTranslator | null = null;

function mount(html: string): HTMLElement {
  document.body.innerHTML = html;
  translator = new DomTranslator();
  translator.start(document.body);
  translator.setDictionary(GERMAN);
  return document.body;
}

afterEach(() => {
  translator?.stop();
  translator = null;
  document.body.innerHTML = "";
});

describe("translateText", () => {
  const compiled = compileDictionary(GERMAN);

  it("translates an exact text and keeps the whitespace around it", () => {
    expect(translateText(compiled, "Account", false)).toBe("Konto");
    expect(translateText(compiled, "  Sign out\n", false)).toBe("  Abmelden\n");
    expect(translateText(compiled, " players   online ", false)).toBe(" Spieler online ");
  });

  it("leaves everything that is not a UI string alone", () => {
    for (const data of ["xX_Player_Xx", "Account settings", "account", "42", "", "A", "[12:00] Kick requested", "Sign out now"]) {
      expect(translateText(compiled, data, false), data).toBeNull();
    }
  });

  it("fills a pattern and translates a value that is itself a UI string", () => {
    expect(translateText(compiled, "Showing the 25 most recent.", false)).toBe("Die 25 neuesten werden gezeigt.");
    expect(translateText(compiled, "Weapon list needs at least one entry in Account.", false)).toBe(
      "Weapon list braucht mindestens einen Eintrag in Konto.",
    );
  });

  it("applies a one-word pattern only where the caller says it is a control", () => {
    expect(translateText(compiled, "Kick Rayan", true)).toBe("Rayan kicken");
    expect(translateText(compiled, "Kick Rayan", false)).toBeNull();
  });

  it("remembers a miss per mode, so a control still gets its pattern afterwards", () => {
    const misses = new Set<string>();
    expect(translateText(compiled, "Kick Rayan", false, misses)).toBeNull();
    expect(translateText(compiled, "Kick Rayan", true, misses)).toBe("Rayan kicken");
  });
});

describe("DomTranslator", () => {
  it("translates what is on the page, including placeholders and labels", () => {
    const body = mount(
      '<nav><a href="/a">Account</a><button aria-label="Sign out" title="Language">x</button></nav>' +
        '<input placeholder="Search players"><p><b>12</b> players online</p>',
    );
    expect(body.querySelector("a")!.textContent).toBe("Konto");
    expect(body.querySelector("button")!.getAttribute("aria-label")).toBe("Abmelden");
    expect(body.querySelector("button")!.getAttribute("title")).toBe("Sprache");
    expect(body.querySelector("input")!.getAttribute("placeholder")).toBe("Spieler suchen");
    expect(body.querySelector("p")!.textContent).toBe("12 Spieler online");
  });

  it("never touches code, text areas, or anything marked translate=no", () => {
    const body = mount(
      '<code>Account</code><pre>Sign out</pre><textarea>Account</textarea>' +
        '<div translate="no"><span>Account</span></div><span class="notranslate">Language</span><i>Account</i>',
    );
    expect(body.querySelector("code")!.textContent).toBe("Account");
    expect(body.querySelector("pre")!.textContent).toBe("Sign out");
    expect(body.querySelector("textarea")!.textContent).toBe("Account");
    expect(body.querySelector("div span")!.textContent).toBe("Account");
    expect(body.querySelector(".notranslate")!.textContent).toBe("Language");
    expect(body.querySelector("i")!.textContent).toBe("Konto");
  });

  it("translates nodes that are added later and texts React rewrites in place", () => {
    const body = mount("<div id=host></div>");
    const host = body.querySelector("#host")!;
    const item = document.createElement("span");
    item.textContent = "Account";
    host.append(item);
    translator!.flush();
    expect(item.textContent).toBe("Konto");

    // React updates a text node by assigning nodeValue
    item.firstChild!.nodeValue = "Sign out";
    translator!.flush();
    expect(item.textContent).toBe("Abmelden");

    // and replaces the only child through textContent
    item.textContent = "Language";
    translator!.flush();
    expect(item.textContent).toBe("Sprache");

    item.setAttribute("title", "Account");
    translator!.flush();
    expect(item.getAttribute("title")).toBe("Konto");
  });

  it("keeps the same nodes: it only assigns values", () => {
    const body = mount("<p>Account</p>");
    const paragraph = body.querySelector("p")!;
    const textNode = paragraph.firstChild;
    translator!.setDictionary({ Account: "Compte" });
    expect(paragraph.firstChild).toBe(textNode);
    expect(paragraph.childNodes.length).toBe(1);
    expect(paragraph.textContent).toBe("Compte");
  });

  it("switches language from the English wording, not from the previous translation", () => {
    const body = mount('<p>Account</p><input placeholder="Search players">');
    translator!.setDictionary({ Account: "Compte", "Search players": "Chercher des joueurs" });
    expect(body.querySelector("p")!.textContent).toBe("Compte");
    expect(body.querySelector("input")!.getAttribute("placeholder")).toBe("Chercher des joueurs");
  });

  it("puts the English wording back when the language is English again or it stops", () => {
    const body = mount('<p>Account</p><button aria-label="Sign out">x</button>');
    translator!.setDictionary(null);
    expect(body.querySelector("p")!.textContent).toBe("Account");
    expect(body.querySelector("button")!.getAttribute("aria-label")).toBe("Sign out");

    translator!.setDictionary(GERMAN);
    expect(body.querySelector("p")!.textContent).toBe("Konto");
    translator!.stop();
    expect(body.querySelector("p")!.textContent).toBe("Account");
    expect(body.querySelector("button")!.getAttribute("aria-label")).toBe("Sign out");
  });

  it("does not translate a translation again when the result is itself a key", () => {
    // "Online" -> "Online!" and nothing maps "Online!"; a second pass must leave it
    const body = mount("<p>Online</p>");
    translator!.flush();
    translator!.setDictionary(GERMAN);
    expect(body.querySelector("p")!.textContent).toBe("Online!");
  });

  it("uses one-word patterns on controls but not in running text", () => {
    const body = mount("<button>Kick Rayan</button><p>Kick Rayan</p><td>Kick requested by staff</td>");
    expect(body.querySelector("button")!.textContent).toBe("Rayan kicken");
    expect(body.querySelector("p")!.textContent).toBe("Kick Rayan");
    expect(body.textContent).toContain("Kick requested by staff");
  });

  it("leaves data that only looks similar untouched", () => {
    const body = mount("<ul><li>Account #4411</li><li>sign out</li><li>Sign out </li></ul>");
    const items = [...body.querySelectorAll("li")].map((item) => item.textContent);
    expect(items).toEqual(["Account #4411", "sign out", "Abmelden "]);
  });
});
