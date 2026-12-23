import { useEffect, useRef, useState } from "react";

/** The width a chart has, and the height, which draws itself in pixels so that its text keeps its size. */
export function useWidth<Frame extends HTMLElement = HTMLElement>() {
  const ref = useRef<Frame>(null);
  const [{ width, height }, setSize] = useState({ width: 560, height: 200 });
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(([entry]) => setSize({ width: Math.max(260, Math.floor(entry!.contentRect.width)), height: Math.floor(entry!.contentRect.height) }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width, height] as const;
}
