import { useEffect, useState } from "react";

/** In ms. A page that was not drawn for a while goes on from where it was, and a fast screen leaves time for other work. */
const STEP = { longest: 50, shortest: 12 };

/** Seconds that went by while it was on. It starts anew with every other `run`. */
export function useClock(isOn: boolean, run: unknown = null): number {
  const [clock, setClock] = useState({ run, time: 0 });
  const time = clock.run === run ? clock.time : 0;
  useEffect(() => {
    if (!isOn) return;
    let frame = 0;
    let before: number | null = null;
    const step = (now: number) => {
      frame = requestAnimationFrame(step);
      before ??= now;
      if (now - before < STEP.shortest) return;
      const passed = Math.min(STEP.longest, now - before) / 1000;
      before = now;
      setClock((last) => ({ run, time: (last.run === run ? last.time : 0) + passed }));
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [isOn, run]);
  return time;
}
