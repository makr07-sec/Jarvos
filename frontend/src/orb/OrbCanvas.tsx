import { useEffect, useRef } from "react";
import type { OrbState } from "../types";
import { OrbRenderer } from "./renderer";

interface OrbCanvasProps {
  state: OrbState;
  /** Live level source: mic amplitude while Listening, TTS envelope while
   *  Speaking. Sampled every animation frame. */
  levelSource: () => number;
  reducedMotion: boolean;
  /** Accessible label describing the orb's current state. */
  label: string;
}

export default function OrbCanvas({ state, levelSource, reducedMotion, label }: OrbCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<OrbRenderer | null>(null);
  const levelRef = useRef(levelSource);
  levelRef.current = levelSource;

  if (rendererRef.current === null) rendererRef.current = new OrbRenderer();
  rendererRef.current.reducedMotion = reducedMotion;

  useEffect(() => {
    rendererRef.current?.setState(state);
  }, [state]);

  useEffect(() => {
    const cv = canvasRef.current;
    const renderer = rendererRef.current;
    if (!cv || !renderer) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return; // e.g. jsdom in unit tests

    let W = 0;
    let H = 0;
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = cv.clientWidth;
      H = cv.clientHeight;
      cv.width = W * dpr;
      cv.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener("resize", resize);

    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      renderer.update(dt, levelRef.current());
      renderer.draw(ctx, W, H);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return <canvas ref={canvasRef} className="orb-canvas" role="img" aria-label={label} />;
}
