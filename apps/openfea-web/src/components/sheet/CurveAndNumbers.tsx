import { useState, type ReactNode } from "react";

/** A curve beside its numbers, or one of the two where there is no room for both. */
export function CurveAndNumbers({ curve, children }: { curve: ReactNode; children: ReactNode }) {
  const [shown, setShown] = useState<"curve" | "numbers">("curve");
  return (
    <div className="curve-and-numbers" data-shown={shown}>
      <div className="segmented" role="group" aria-label="Show">
        <button type="button" className={shown === "curve" ? "active" : undefined} aria-pressed={shown === "curve"} onClick={() => setShown("curve")}>Curve</button>
        <button type="button" className={shown === "numbers" ? "active" : undefined} aria-pressed={shown === "numbers"} onClick={() => setShown("numbers")}>Numbers</button>
      </div>
      {curve}
      {/* A table scrolls to what is shown when it is drawn, which it is not while it is hidden. */}
      <div key={shown} className="numbers">{children}</div>
    </div>
  );
}
