"use client";

import { useRef, useState } from "react";

import { Ico } from "./icons";

const SERVER_CFG = `add_ace resource.Wails command allow
add_unsafe_child_process_permission "Wails"
add_unsafe_worker_permission "Wails"

ensure Wails`;

function CopyBlock({ label, code }: { label: string; code: string }) {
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
          {state === "copied" ? "Copied" : state === "failed" ? "Select it" : "Copy"}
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

export function Faq() {
  return (
    <div className="faq">
      <FaqItem question="How does installation work?" defaultOpen>
        <p>Four steps, no framework edits.</p>
        <ol>
          <li>Redeem your license in the panel and add your server IP.</li>
          <li>
            Unzip the resource as <code>resources/Wails</code>.
          </li>
          <li>
            Paste three lines into your <code>server.cfg</code>.
          </li>
          <li>Start the server. Wails connects and updates itself.</li>
        </ol>
        <CopyBlock label="server.cfg" code={SERVER_CFG} />
      </FaqItem>
      <FaqItem question="Does it work with ESX / QBCore?">
        <p>Yep. Wails is standalone and runs next to ESX, QBCore or whatever you&apos;re using. No framework edits needed.</p>
      </FaqItem>
      <FaqItem question="Will it lag my server?">
        <p>No. It&apos;s built to run next to your framework with minimal overhead.</p>
      </FaqItem>
      <FaqItem question="What kinds of cheats does it catch?">
        <p>
          Flying around, god mode, aim assist, spawning stuff, cheat menus and executors, server exploits and sketchy joins
          like VPNs or fresh accounts. You choose what&apos;s on, per server. Every detection is included, no premium tier.
        </p>
      </FaqItem>
      <FaqItem question="What if it bans the wrong guy?">
        <p>
          Every automated ban comes with a clip and a screenshot, so you can check it yourself. If it was wrong, unban in one
          click. Put staff and testers in a bypass group so they never get hit.
        </p>
      </FaqItem>
      <FaqItem question="Does it catch [insert menu name]?">
        <p>
          We don&apos;t name menus, cheaters read websites too. No anticheat catches literally everything. We just make
          cheating on your server a really bad idea.
        </p>
      </FaqItem>
      <FaqItem question="Does it update itself?">
        <p>
          Yes. Wails connects to the license server on every start and updates itself, so there is nothing to download by
          hand.
        </p>
      </FaqItem>
      <FaqItem question="I run more than one server.">
        <p>One license per server, because it&apos;s tied to your server IP. All your servers show up in the same panel.</p>
      </FaqItem>
      <FaqItem question="How do I get a license?">
        <p>Licenses can&apos;t be bought right now. Join our Discord and open a ticket, we&apos;ll sort you out there.</p>
      </FaqItem>
    </div>
  );
}
