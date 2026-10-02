"use client";

import { useEffect, useRef, useState } from "react";

const JOKES = [
  "new account? same ban",
  "i did nothing",
  "it was my little brother",
  "lag, i swear",
  "caught mid-rampage",
  "admin banned?!",
  "bro thought he was invisible",
  "noclip? not today",
  "flying car? grounded",
  "skill issue",
  "gg no re",
  "my cousin was on my pc",
  "see you never",
  "go touch grass",
];

const FACTS = [
  "16 players live at once",
  "a clip with every ban",
  "every detection in every plan",
  "from €15 a month",
  "lifetime €80",
  "unban in 1 click",
  "bypass groups for staff",
  "runs next to esx & qbcore",
  "auto updates",
  "all servers, 1 panel",
  "crypto, paypal, paysafe",
  "discord ban logs",
];

const ITEMS = JOKES.flatMap((joke, i) => [
  { text: joke, fact: false },
  { text: FACTS[i % FACTS.length], fact: true },
]);

const PIXELS_PER_SECOND = 70;

// The track holds the same group twice and slides by -50%. One group must be wider than the
// viewport, otherwise the end of the loop shows an empty gap on wide screens.
export function SiteTicker() {
  const groupRef = useRef<HTMLDivElement>(null);
  const [repeat, setRepeat] = useState(1);
  const [duration, setDuration] = useState(60);

  useEffect(() => {
    function measure() {
      const group = groupRef.current;
      if (!group) return;
      const setWidth = group.scrollWidth / repeat;
      if (setWidth <= 0) return;
      const needed = Math.max(1, Math.ceil((window.innerWidth + 200) / setWidth));
      if (needed !== repeat) {
        setRepeat(needed);
        return;
      }
      setDuration(Math.round(group.scrollWidth / PIXELS_PER_SECOND));
    }

    measure();
    void document.fonts?.ready.then(measure);
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [repeat]);

  const group = (key: string, ref?: React.Ref<HTMLDivElement>) => (
    <div key={key} ref={ref} className="flex shrink-0">
      {Array.from({ length: repeat }).flatMap((_, r) =>
        ITEMS.map((item, i) => (
          <span
            key={`${r}-${i}`}
            className={`whitespace-nowrap py-4 font-display text-[17px] uppercase leading-none tracking-wide after:mx-[26px] after:text-primary after:content-['/'] md:text-xl ${
              item.fact ? "text-zinc-100" : "text-zinc-500"
            }`}
          >
            {item.text}
          </span>
        )),
      )}
    </div>
  );

  return (
    <div className="site-ticker overflow-hidden border-y border-zinc-800 bg-zinc-950" aria-hidden="true">
      <div className="site-ticker-track" style={{ "--site-ticker-duration": `${duration}s` } as React.CSSProperties}>
        {group("a", groupRef)}
        {group("b")}
      </div>
    </div>
  );
}
