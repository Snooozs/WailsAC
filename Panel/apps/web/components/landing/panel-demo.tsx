"use client";

import Image from "next/image";
import { useEffect, useRef } from "react";

import evidence from "@/public/showcase/landing/evidence.jpg";
import thumbA from "@/public/showcase/landing/th-a.jpg";
import thumbB from "@/public/showcase/landing/th-b.jpg";
import thumbC from "@/public/showcase/landing/th-c.jpg";
import thumbD from "@/public/showcase/landing/th-d.jpg";

import { Ico } from "./icons";

const STAGE_HEIGHT = 500;

const ROWS = [
  { initials: "9F", id: "9f2c…b7e1", detection: "AntiWeaponSpawner", when: "12 min ago", thumb: thumbA },
  { initials: "41", id: "41a8…0d93", detection: "Teleport", when: "1 h ago", thumb: thumbC },
  { initials: "E0", id: "e07b…5c26", detection: "AntiLuaMenu", when: "3 h ago", thumb: thumbD },
  { initials: "7D", id: "7d30…e1a4", detection: "NoClip", when: "Yesterday", thumb: thumbB },
];

function Thumb({ src }: { src: typeof evidence }) {
  return (
    <div className="th2">
      <Image src={src} alt="" sizes="112px" />
    </div>
  );
}

/** The panel's Bans page as live HTML: a ban arrives, its receipt opens and the saved clip plays. All
 * timings come from one 16s loop in landing.css, so the keyframe percentages and the delays below
 * have to stay in step. The whole stage is drawn at a fixed size and scaled to fit. */
export function PanelDemo() {
  const visualRef = useRef<HTMLDivElement>(null);
  const tiltRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const visual = visualRef.current;
    const tilt = tiltRef.current;
    const frame = frameRef.current;
    const stage = stageRef.current;
    if (!visual || !tilt || !frame || !stage) return;

    const fit = () => {
      const w = frame.clientWidth;
      if (!w) return;
      const compact = w < 520;
      const scale = w / (compact ? 560 : 820);
      stage.classList.toggle("compact", compact);
      stage.style.setProperty("--s", String(scale));
      frame.style.aspectRatio = "auto";
      frame.style.height = `${STAGE_HEIGHT * scale}px`;
    };
    fit();
    const resizeObserver = new ResizeObserver(fit);
    resizeObserver.observe(frame);

    const visibility = new IntersectionObserver(
      ([entry]) => stage.classList.toggle("paused", !entry.isIntersecting),
      { threshold: 0 },
    );
    visibility.observe(visual);

    let cleanupTilt = () => {};
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reduce && window.matchMedia("(hover: hover)").matches) {
      let tx = 0;
      let ty = 0;
      let cx = 0;
      let cy = 0;
      let raf = 0;
      const step = () => {
        cx += (tx - cx) * 0.07;
        cy += (ty - cy) * 0.07;
        tilt.style.setProperty("--ry", `${cx.toFixed(2)}deg`);
        tilt.style.setProperty("--rx", `${cy.toFixed(2)}deg`);
        raf = Math.abs(tx - cx) > 0.02 || Math.abs(ty - cy) > 0.02 ? requestAnimationFrame(step) : 0;
      };
      const onMove = (e: PointerEvent) => {
        tx = (e.clientX / window.innerWidth - 0.5) * 10;
        ty = -(e.clientY / window.innerHeight - 0.5) * 7;
        if (!raf) raf = requestAnimationFrame(step);
      };
      window.addEventListener("pointermove", onMove, { passive: true });
      cleanupTilt = () => {
        window.removeEventListener("pointermove", onMove);
        cancelAnimationFrame(raf);
      };
    }

    return () => {
      resizeObserver.disconnect();
      visibility.disconnect();
      cleanupTilt();
    };
  }, []);

  return (
    <div className="visual" ref={visualRef}>
      <div className="float">
        <div className="tilt" ref={tiltRef}>
          <div
            className="pw"
            ref={frameRef}
            role="img"
            aria-label="Animated preview of the Wails panel: an automatic ban appears, its receipt opens and the saved clip plays"
          >
            <div className="stage" ref={stageRef} aria-hidden="true">
              <div className="bar">
                <i />
                <i />
                <i />
                <span>wailsac.eu/dashboard</span>
              </div>
              <div className="body">
                <aside className="side">
                  <div className="sbrand">
                    <Image src="/brand/wails-logo-mark.png" alt="" width={22} height={18} />
                    <div>
                      <b>Wails Panel</b>
                      <small>Customer area</small>
                    </div>
                  </div>
                  <div className="nv">
                    <Ico name="panel" />
                    Overview
                  </div>
                  <div className="nv">
                    <Ico name="users" />
                    Players
                  </div>
                  <div className="nv">
                    <Ico name="monitor" />
                    Multistream
                  </div>
                  <div className="nv on">
                    <Ico name="ban" />
                    Bans
                  </div>
                  <div className="nv">
                    <Ico name="sliders" />
                    Configuration
                  </div>
                  <div className="nv">
                    <Ico name="term" />
                    Console
                  </div>
                  <div className="acct">
                    <i>YA</i>
                    <span>Your account</span>
                  </div>
                </aside>

                <div className="main">
                  <div className="head">
                    <h4>My FiveM Server</h4>
                    <span className="on-badge">
                      <i />
                      Online
                    </span>
                  </div>
                  <div className="bt">
                    <b>Bans</b>
                    <small>Automatically issued bans</small>
                  </div>
                  <div className="srch">
                    <Ico name="search" />
                    Search by player or detection
                  </div>
                  <div className="tbl">
                    <div className="tr th">
                      <span>Player</span>
                      <span>Detection</span>
                      <span>Banned by</span>
                      <span>Date</span>
                      <span>Evidence</span>
                    </div>
                    <div className="tr nw">
                      <div className="pl">
                        <i>5C</i>5c1e…a7f0
                      </div>
                      <span className="chip">NoClip</span>
                      <span className="by">
                        <Ico name="shield" />
                        Wails
                      </span>
                      <span className="dt">just now</span>
                      <Thumb src={evidence} />
                    </div>
                    {ROWS.map((row) => (
                      <div className="tr" key={row.id}>
                        <div className="pl">
                          <i>{row.initials}</i>
                          {row.id}
                        </div>
                        <span className="chip">{row.detection}</span>
                        <span className="by">
                          <Ico name="shield" />
                          Wails
                        </span>
                        <span className="dt">{row.when}</span>
                        <Thumb src={row.thumb} />
                      </div>
                    ))}
                  </div>

                  <div className="toast">
                    <span className="ti">
                      <Ico name="shield" />
                    </span>
                    <div>
                      <b>Ban issued</b>
                      <small>NoClip · evidence saved</small>
                    </div>
                  </div>

                  <div className="drawer">
                    <div className="dh dI" style={{ animationDelay: "6.08s" }}>
                      <div>
                        <b>license:5c1e…a7f0</b>
                        <small>Automated ban receipt</small>
                      </div>
                      <Ico name="x" />
                    </div>
                    <div className="frow dI" style={{ animationDelay: "6.4s" }}>
                      <div className="fld">
                        <small>Detection</small>
                        <span className="chip">NoClip</span>
                      </div>
                      <div className="fld">
                        <small>Banned by</small>
                        <span>Wails Anticheat</span>
                      </div>
                    </div>
                    <div className="dI" style={{ animationDelay: "6.72s" }}>
                      <div className="evl">
                        <span>Evidence</span>
                        <em>Open video and screenshot</em>
                      </div>
                    </div>
                    <div className="vid dI" style={{ animationDelay: "7.04s" }}>
                      <Image src={evidence} alt="" sizes="640px" />
                      <div className="rec">
                        <i />
                        CLIP
                      </div>
                      <div className="vc">
                        <Ico name="play" />
                        <span className="trk">
                          <i />
                        </span>
                        <span>0:05</span>
                      </div>
                    </div>
                    <div className="saved dI" style={{ animationDelay: "7.36s" }}>
                      <div>
                        <Ico name="check" />
                        Clip saved
                      </div>
                      <div>
                        <Ico name="check" />
                        Screenshot saved
                      </div>
                    </div>
                    <div className="unban dI" style={{ animationDelay: "7.68s" }}>
                      Unban
                    </div>
                  </div>

                  <span className="rip" style={{ left: "var(--tx)", top: "var(--ty)", animationDelay: "5.6s" }} />
                  <span className="rip" style={{ left: "var(--vx)", top: "var(--vy)", animationDelay: "7.52s" }} />
                  <span className="rip" style={{ left: "var(--cx)", top: "var(--cy)", animationDelay: "12.8s" }} />
                  <svg className="cur" viewBox="0 0 18 22" aria-hidden="true">
                    <path
                      d="M3 2v15l4-3.8 2.8 6.3 2.5-1.1-2.7-6.2L15 12z"
                      fill="#fff"
                      stroke="#0a0506"
                      strokeWidth="1.2"
                      strokeLinejoin="round"
                    />
                  </svg>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
