import { useEffect, useState } from "react";
import type { ReducedMotionOverride } from "../types";

/** Spec §6.5 Accessibility: reduced-motion override (auto / on / off);
 *  "auto" follows the OS prefers-reduced-motion setting. */
export function useReducedMotion(override: ReducedMotionOverride): boolean {
  const [system, setSystem] = useState(false);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setSystem(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setSystem(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  if (override === "on") return true;
  if (override === "off") return false;
  return system;
}
