"use client";

import * as React from "react";
import { LazyMotion, domAnimation, m, useScroll, useTransform } from "framer-motion";
import { useReducedMotion } from "@/lib/motion-preference";

/**
 * Translucent, hue-shifted chromatic light planes ("Luminous Energy").
 *
 * Three soft radial planes (periwinkle #6B8CFF -> sky-cyan #56CCF2 ->
 * soft indigo-violet #8B7CF6) drift gently behind the hero or closing canvas.
 * Pointer parallax writes straight to CSS transforms via rAF so moving the
 * mouse never re-renders React. Under reduced motion the planes rest cleanly.
 */
export function LuminousField({
  variant = "hero",
  className,
}: {
  variant?: "hero" | "closing" | "deep";
  className?: string;
}) {
  const hostRef = React.useRef<HTMLDivElement>(null);
  const planeARef = React.useRef<HTMLDivElement>(null);
  const planeBRef = React.useRef<HTMLDivElement>(null);
  const planeCRef = React.useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();

  const { scrollYProgress } = useScroll({
    target: hostRef,
    offset: ["start start", "end start"],
  });
  const scrollShiftY = useTransform(scrollYProgress, [0, 1], [0, variant === "hero" ? 64 : 24]);
  const scrollFade = useTransform(scrollYProgress, [0, 1], [1, variant === "hero" ? 0.55 : 0.9]);

  React.useEffect(() => {
    if (reduce) return;
    if (typeof window === "undefined") return;
    const fine = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    if (!fine) return;

    let targetX = 0;
    let targetY = 0;
    let currX = 0;
    let currY = 0;
    let raf = 0;

    const apply = () => {
      raf = 0;
      currX += (targetX - currX) * 0.08;
      currY += (targetY - currY) * 0.08;

      if (planeARef.current) {
        planeARef.current.style.transform = `translate3d(${(currX * 36).toFixed(2)}px, ${(currY * 22).toFixed(2)}px, 0)`;
      }
      if (planeBRef.current) {
        planeBRef.current.style.transform = `translate3d(${(-currX * 28).toFixed(2)}px, ${(currY * 32).toFixed(2)}px, 0)`;
      }
      if (planeCRef.current) {
        planeCRef.current.style.transform = `translate3d(${(currX * 18).toFixed(2)}px, ${(-currY * 24).toFixed(2)}px, 0)`;
      }

      if (Math.abs(targetX - currX) > 0.002 || Math.abs(targetY - currY) > 0.002) {
        raf = window.requestAnimationFrame(apply);
      }
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      targetX = (e.clientX / Math.max(window.innerWidth, 1)) * 2 - 1;
      targetY = (e.clientY / Math.max(window.innerHeight, 1)) * 2 - 1;
      if (!raf) raf = window.requestAnimationFrame(apply);
    };

    const onLeave = () => {
      targetX = 0;
      targetY = 0;
      if (!raf) raf = window.requestAnimationFrame(apply);
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
    return () => {
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [reduce]);

  const cls = className ? `alv-luminous ${className}` : "alv-luminous";

  return (
    <LazyMotion features={domAnimation}>
      <m.div
        ref={hostRef}
        className={cls}
        data-variant={variant}
        aria-hidden="true"
        style={reduce ? undefined : { y: scrollShiftY, opacity: scrollFade }}
      >
        <div ref={planeARef} className="alv-luminous-track">
          <div className="alv-luminous-plane alv-luminous-a" />
        </div>
        <div ref={planeBRef} className="alv-luminous-track">
          <div className="alv-luminous-plane alv-luminous-b" />
        </div>
        <div ref={planeCRef} className="alv-luminous-track">
          <div className="alv-luminous-plane alv-luminous-c" />
        </div>
        <div className="alv-luminous-mesh" />
      </m.div>
    </LazyMotion>
  );
}
