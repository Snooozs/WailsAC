"use client";

import { useEffect, useRef } from "react";

type Particle = {
  x: number;
  y: number;
  r: number;
  depth: number;
  bx: number;
  by: number;
  vx: number;
  vy: number;
  a: number;
  tw: number;
  ts: number;
  s: 0 | 1;
};

const RADIUS = 170;
const LINK = 190;

function makeSprite(rgb: string) {
  const sprite = document.createElement("canvas");
  sprite.width = sprite.height = 64;
  const c = sprite.getContext("2d");
  if (!c) return sprite;
  const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, `rgba(${rgb},1)`);
  g.addColorStop(0.22, `rgba(${rgb},0.7)`);
  g.addColorStop(1, `rgba(${rgb},0)`);
  c.fillStyle = g;
  c.fillRect(0, 0, 64, 64);
  return sprite;
}

const rnd = (a: number, b: number) => a + Math.random() * (b - a);

export function ParticleField({ className = "fx" }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = ref.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx) return;

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const sprites = [makeSprite("255,91,79"), makeSprite("255,217,213")];
    const mouse = { x: -9999, y: -9999, vx: 0, vy: 0, active: false };
    const parts: Particle[] = [];
    let W = 0;
    let H = 0;
    let raf = 0;

    const spawn = (anywhere: boolean): Particle => {
      const r = rnd(0.7, 2.4);
      return {
        x: rnd(0, W),
        y: anywhere ? rnd(0, H) : H + 10,
        r,
        depth: r / 2.4,
        bx: rnd(-0.1, 0.1),
        by: -rnd(0.12, 0.4),
        vx: 0,
        vy: 0,
        a: rnd(0.4, 0.9),
        tw: rnd(0, 6.28),
        ts: rnd(0.4, 1.4),
        s: Math.random() < 0.82 ? 0 : 1,
      };
    };

    const resize = () => {
      W = window.innerWidth;
      H = window.innerHeight;
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const n = Math.max(34, Math.min(160, Math.round((W * H) / 11000)));
      while (parts.length < n) parts.push(spawn(true));
      parts.length = n;
    };
    resize();

    const draw = (t: number, dt: number, dy: number) => {
      ctx.clearRect(0, 0, W, H);
      ctx.globalCompositeOperation = "lighter";
      const near: Array<[Particle, number]> = [];
      for (const p of parts) {
        p.y -= dy * p.depth * 0.35;
        if (mouse.active) {
          const ox = p.x - mouse.x;
          const oy = p.y - mouse.y;
          const d2 = ox * ox + oy * oy;
          if (d2 < RADIUS * RADIUS) {
            const d = Math.sqrt(d2) || 1;
            let f = 1 - d / RADIUS;
            f = f * f;
            p.vx += ((ox / d) * 1.1 * f + mouse.vx * 0.012 * f) * dt;
            p.vy += ((oy / d) * 1.1 * f + mouse.vy * 0.012 * f) * dt;
          }
          if (d2 < LINK * LINK) near.push([p, Math.sqrt(d2)]);
        }
        p.vx += (p.bx - p.vx) * 0.04 * dt;
        p.vy += (p.by - p.vy) * 0.04 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (p.y < -24) {
          p.y = H + 12;
          p.x = rnd(0, W);
        } else if (p.y > H + 40) {
          p.y = -12;
        }
        if (p.x < -24) p.x = W + 20;
        else if (p.x > W + 24) p.x = -20;
        ctx.globalAlpha = p.a * (0.65 + 0.35 * Math.sin(t * 0.001 * p.ts + p.tw));
        const size = p.r * 8;
        ctx.drawImage(sprites[p.s], p.x - size / 2, p.y - size / 2, size, size);
      }
      if (near.length) {
        ctx.lineWidth = 0.8;
        ctx.strokeStyle = "rgb(255,91,79)";
        for (const [p, d] of near) {
          ctx.globalAlpha = (1 - d / LINK) * 0.32;
          ctx.beginPath();
          ctx.moveTo(mouse.x, mouse.y);
          ctx.lineTo(p.x, p.y);
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
    };

    if (reduce) {
      draw(0, 0, 0);
      const onResize = () => {
        resize();
        draw(0, 0, 0);
      };
      window.addEventListener("resize", onResize);
      return () => window.removeEventListener("resize", onResize);
    }

    let last = performance.now();
    let lastScroll = window.scrollY;
    const frame = (t: number) => {
      const dt = Math.min(32, t - last) / 16.67;
      last = t;
      const dy = window.scrollY - lastScroll;
      lastScroll = window.scrollY;
      mouse.vx *= 0.82;
      mouse.vy *= 0.82;
      draw(t, dt, dy);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    const onMove = (e: PointerEvent) => {
      if (mouse.active) {
        mouse.vx = Math.max(-60, Math.min(60, mouse.vx + (e.clientX - mouse.x)));
        mouse.vy = Math.max(-60, Math.min(60, mouse.vy + (e.clientY - mouse.y)));
      }
      mouse.x = e.clientX;
      mouse.y = e.clientY;
      mouse.active = true;
    };
    const off = () => {
      mouse.active = false;
    };
    const onUp = (e: PointerEvent) => {
      if (e.pointerType === "touch") off();
    };

    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", off);
    window.addEventListener("blur", off);
    document.documentElement.addEventListener("mouseleave", off);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", off);
      window.removeEventListener("blur", off);
      document.documentElement.removeEventListener("mouseleave", off);
    };
  }, []);

  return <canvas ref={ref} className={className} aria-hidden="true" />;
}
