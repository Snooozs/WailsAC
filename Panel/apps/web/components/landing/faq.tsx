"use client";

import { useRef, useState } from "react";

import { type FaqEntry, type Lang, LANDING_COPY, SERVER_CFG } from "./copy";
import { Ico } from "./icons";

function CopyBlock({ label, code, lang }: { label: string; code: string; lang: Lang }) {
  const text = LANDING_COPY[lang].copy;
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setState("copied");
    } catch {
      setState("failed");
    }
    setTimeout(() => setState("idle"), 1600);
  }

  return (
    <div className="code">
      <div className="ch">
        <span>{label}</span>
        <button className="copy" type="button" onClick={copy}>
          {state === "copied" ? text.copied : state === "failed" ? text.failed : text.idle}
        </button>
      </div>
      <pre>{code}</pre>
    </div>
  );
}

function FaqItem({ question, defaultOpen, children }: { question: string; defaultOpen?: boolean; children: React.ReactNode }) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const answerRef = useRef<HTMLDivElement>(null);
  const animationRef = useRef<Animation | null>(null);
  const [isOpen, setIsOpen] = useState(Boolean(defaultOpen));

  // `open` is flipped by hand so the answer can animate its height before the element closes.
  function toggle(event: React.MouseEvent) {
    event.preventDefault();
    const details = detailsRef.current;
    const answer = answerRef.current;
    if (!details || !answer) return;

    const opening = !isOpen;
    const from = opening && !details.open ? 0 : answer.getBoundingClientRect().height;
    animationRef.current?.cancel();
    animationRef.current = null;
    setIsOpen(opening);
    if (opening) details.open = true;

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce || !answer.animate) {
      if (!opening) details.open = false;
      return;
    }

    const to = opening ? answer.scrollHeight : 0;
    const animation = answer.animate(
      [
        { height: `${from}px`, opacity: opening ? 0 : 1 },
        { height: `${to}px`, opacity: opening ? 1 : 0 },
      ],
      { duration: 340, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", fill: "both" },
    );
    animationRef.current = animation;
    animation.onfinish = () => {
      if (!opening) details.open = false;
      animation.cancel();
      if (animationRef.current === animation) animationRef.current = null;
    };
  }

  return (
    <details ref={detailsRef} open={defaultOpen || undefined} className={isOpen ? "is-open" : undefined}>
      <summary onClick={toggle}>
        {question}
        <Ico name="down" />
      </summary>
      <div className="ans" ref={answerRef}>
        {children}
      </div>
    </details>
  );
}

/** Inline code between backticks, the only markup the FAQ text uses. */
function withCode(text: string) {
  return text.split("`").map((part, index) => (index % 2 === 1 ? <code key={index}>{part}</code> : part));
}

function FaqAnswer({ entry, lang }: { entry: FaqEntry; lang: Lang }) {
  return (
    <>
      {entry.paragraphs.map((paragraph) => (
        <p key={paragraph}>{withCode(paragraph)}</p>
      ))}
      {entry.steps && (
        <ol>
          {entry.steps.map((step) => (
            <li key={step}>{withCode(step)}</li>
          ))}
        </ol>
      )}
      {entry.serverCfg && <CopyBlock label="server.cfg" code={SERVER_CFG} lang={lang} />}
    </>
  );
}

export function Faq({ entries, lang = "en" }: { entries: FaqEntry[]; lang?: Lang }) {
  return (
    <div className="faq">
      {entries.map((entry) => (
        <FaqItem key={entry.question} question={entry.question} defaultOpen={entry.open}>
          <FaqAnswer entry={entry} lang={lang} />
        </FaqItem>
      ))}
    </div>
  );
}
