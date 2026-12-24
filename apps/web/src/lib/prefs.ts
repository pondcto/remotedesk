"use client";
import { useEffect, useState } from "react";

/** Conveniences remembered by this browser only. */
export interface Prefs { quality: "auto" | "sharp" | "smooth"; scale: "fit" | "actual"; lockKeyboard: boolean }
export const DEFAULTS: Prefs = { quality: "auto", scale: "fit", lockKeyboard: true };

export function readPrefs(): Prefs {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem("rm-prefs") ?? "{}") };
  } catch {
    return DEFAULTS;
  }
}
export function usePrefs(): [Prefs, (change: Partial<Prefs>) => void] {
  const [prefs, setPrefs] = useState(DEFAULTS);
  useEffect(() => setPrefs(readPrefs()), []);
  return [prefs, (change) => {
    const next = { ...readPrefs(), ...change };
    setPrefs(next);
    try {
      localStorage.setItem("rm-prefs", JSON.stringify(next));
    } catch {
      // Private windows may refuse. The choice still applies until the page closes.
    }
  }];
}
