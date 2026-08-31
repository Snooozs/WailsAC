"use client";

import { useEffect, useRef } from "react";

type Particle = {
  x: number;
  y: number;
  size: number;
  opacity: number;
  depth: number;
  phase: number;
  drift: number;
  fallSpeed: number;
  isSquare: boolean;
};

type PointerState = {
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  clientX: number;
  clientY: number;
  active: boolean;
};

function seededRandom(seed: number) {
  let value = seed >>> 0;

  return () => {
    value = (value * 1664525 + 1013904223) >>> 0;
    return value / 4294967296;
  };
}

function createParticles(width: number, height: number): Particle[] {
  const random = seededRandom(0x5741494c ^ Math.round(width) ^ (Math.round(height) << 8));
  const count = Math.min(100, Math.max(62, Math.round((width * height) / 10000)));

  return Array.from({ length: count }, () => {
    const centeredX = (random() + random() + random()) / 3;

    return {
      x: width * (0.08 + centeredX * 0.84),
      y: height * random(),
      size: 0.9 + random() * 0.65,
      opacity: 0.18 + random() * 0.36,
      depth: 0.35 + random() * 0.65,
      phase: random() * Math.PI * 2,
      drift: 0.35 + random() * 1.1,
      fallSpeed: 0.55 + random() * 1.4,
      isSquare: random() > 0.42,
    };
  });
}

export function LandingParticleField() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d", { alpha: true });

    if (!canvas || !context) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const coarsePointer = window.matchMedia("(pointer: coarse)").matches;
    const pointer: PointerState = {
      x: 0,
      y: 0,
      targetX: 0,
      targetY: 0,
      clientX: 0,
      clientY: 0,
      active: false,
    };

    let width = 0;
    let height = 0;
    let particles: Particle[] = [];
    let animationFrame = 0;

    const resize = () => {
      width = document.documentElement.clientWidth;
      height = window.innerHeight;

      const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(width * pixelRatio);
      canvas.height = Math.round(height * pixelRatio);
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      particles = createParticles(width, height);
    };

    const draw = (timestamp: number) => {
      const seconds = timestamp / 1000;
      context.clearRect(0, 0, width, height);
      context.globalCompositeOperation = "lighter";

      pointer.x += (pointer.targetX - pointer.x) * 0.055;
      pointer.y += (pointer.targetY - pointer.y) * 0.055;

      for (const particle of particles) {
        const horizontalDrift = Math.sin(seconds * 0.22 + particle.phase) * particle.drift;
        const verticalDrift = Math.cos(seconds * 0.17 + particle.phase) * particle.drift;
        const fallingY = (particle.y + seconds * particle.fallSpeed) % (height + 8) - 4;

        let x = particle.x + horizontalDrift + pointer.x * 10 * particle.depth;
        let y = fallingY + verticalDrift + pointer.y * 7 * particle.depth;

        if (pointer.active) {
          const deltaX = pointer.clientX - x;
          const deltaY = pointer.clientY - y;
          const distance = Math.hypot(deltaX, deltaY);

          if (distance < 240) {
            const influence = Math.pow(1 - distance / 240, 2) * particle.depth;
            x += deltaX * influence * 0.018;
            y += deltaY * influence * 0.018;
          }
        }

        const twinkle = 0.84 + Math.sin(seconds * 0.7 + particle.phase) * 0.16;
        const opacity = particle.opacity * twinkle;

        context.fillStyle = `rgba(244, 20, 48, ${opacity * 0.14})`;
        context.fillRect(x - 1.1, y - 1.1, particle.size + 2.2, particle.size + 2.2);
        context.fillStyle = `rgba(244, 20, 48, ${opacity})`;

        if (particle.isSquare) {
          context.fillRect(x, y, particle.size, particle.size);
        } else {
          context.beginPath();
          context.arc(x, y, particle.size * 0.58, 0, Math.PI * 2);
          context.fill();
        }
      }

      context.globalCompositeOperation = "source-over";

      if (!reducedMotion) {
        animationFrame = window.requestAnimationFrame(draw);
      }
    };

    const handlePointerMove = (event: PointerEvent) => {
      pointer.targetX = (event.clientX / Math.max(width, 1) - 0.5) * 2;
      pointer.targetY = (event.clientY / Math.max(height, 1) - 0.5) * 2;
      pointer.clientX = event.clientX;
      pointer.clientY = event.clientY;
      pointer.active = true;
    };

    const handlePointerLeave = () => {
      pointer.targetX = 0;
      pointer.targetY = 0;
      pointer.active = false;
    };

    const handleResize = () => {
      resize();

      if (reducedMotion) {
        draw(0);
      }
    };

    resize();
    draw(0);
    window.addEventListener("resize", handleResize, { passive: true });

    if (!reducedMotion && !coarsePointer) {
      window.addEventListener("pointermove", handlePointerMove, { passive: true });
      document.documentElement.addEventListener("pointerleave", handlePointerLeave);
      window.addEventListener("blur", handlePointerLeave);
    }

    return () => {
      window.cancelAnimationFrame(animationFrame);
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("pointermove", handlePointerMove);
      document.documentElement.removeEventListener("pointerleave", handlePointerLeave);
      window.removeEventListener("blur", handlePointerLeave);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-landing-particle-field
      className="pointer-events-none fixed inset-0 z-0 h-svh w-full opacity-90"
      style={{
        maskImage: "radial-gradient(ellipse at 50% 44%, black 0%, rgba(0, 0, 0, 0.92) 54%, transparent 100%)",
        WebkitMaskImage: "radial-gradient(ellipse at 50% 44%, black 0%, rgba(0, 0, 0, 0.92) 54%, transparent 100%)",
      }}
    />
  );
}
