"use client";

import * as React from "react";
import Link from "next/link";
import { LazyMotion, domAnimation, m, useScroll, useTransform } from "framer-motion";
import { ArrowRight } from "@/components/ui/icons";
import { PublicAction } from "@/components/public/public-motion";
import { Construction } from "./construction";
import { LuminousField } from "./luminous-field";
import { ProductWindow } from "./product-window";
import { useReducedMotion } from "@/lib/motion-preference";

/**
 * The hero opens immediately into both the promise and the live interactive
 * workspace: a Google AI-era luminous ambient energy field behind crisp
 * editorial typography, primary CTAs, and an interactive Alevr window visitors
 * can switch between modes, click starter prompts, or type their own prompt.
 */
export function Hero() {
  const ref = React.useRef<HTMLElement>(null);
  const reduce = useReducedMotion();

  const { scrollYProgress } = useScroll({
    target: ref,
    offset: ["start start", "end start"],
  });
  const orbitZoom = useTransform(scrollYProgress, [0, 1], [1, 1.38]);
  const copyShiftY = useTransform(scrollYProgress, [0, 0.7], [0, -28]);
  const stageLiftY = useTransform(scrollYProgress, [0, 0.6], [0, -18]);

  return (
    <LazyMotion features={domAnimation}>
      <section ref={ref} className="alv-hero" aria-labelledby="alv-hero-title">
        <LuminousField variant="hero" />
        <div className="alv-hero-construction" aria-hidden="true">
          <Construction parallax={!reduce} lamp={!reduce} zoom={reduce ? undefined : orbitZoom} axis={false} />
        </div>
        <div className="alv-hero-veil" aria-hidden="true" />

        <div className="alv-col alv-hero-inner">
          <m.div className="alv-hero-copy" style={reduce ? undefined : { y: copyShiftY }}>
            <p className="alv-hero-eyebrow alv-enter" style={{ ["--i" as string]: 0 }}>
              <span className="alv-hero-dot" aria-hidden="true" />
              <span>Alevr 5 · Unified AI workspace</span>
            </p>
            <h1 id="alv-hero-title" className="alv-display alv-enter" style={{ ["--i" as string]: 1 }}>
              Go further.
            </h1>
            <p className="alv-lede alv-enter" style={{ ["--i" as string]: 2 }}>
              Every frontier model, deep research, autonomous Orbit agents, Nano Banana 3 studio and review-first code — in one calm, luminous workspace.
            </p>
            <div className="alv-actions alv-enter" style={{ ["--i" as string]: 3 }}>
              <PublicAction href="/sign-up">Start for free</PublicAction>
              <PublicAction href="/sign-in" secondary>Sign in</PublicAction>
            </div>
            <p className="alv-hero-meta alv-enter" style={{ ["--i" as string]: 4 }}>
              <Link href="/download" className="alv-hero-mac-link">
                <span>Also native on Mac</span>
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </Link>
            </p>
          </m.div>

          <m.div className="alv-hero-stage alv-enter" style={reduce ? { ["--i" as string]: 0 } : { y: stageLiftY, ["--i" as string]: 3 }}>
            <ProductWindow />
          </m.div>
        </div>
      </section>
    </LazyMotion>
  );
}
