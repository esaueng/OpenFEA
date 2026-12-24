import type { CSSProperties } from "react";
import { Coffee } from "lucide-react";

export const KOFI_URL = "https://ko-fi.com/esau";
const COFFEE_LINK_TEXT = "Buy me a coffee";

/** The "Buy me a coffee" link. It moves only while someone points at it. */
export function KofiLink() {
  return (
    <a className="donate-link" href={KOFI_URL} target="_blank" rel="noreferrer" title="Support OpenFEA on Ko-fi" aria-label={COFFEE_LINK_TEXT}>
      <span className="coffee-mark" aria-hidden="true">
        <span className="coffee-steam coffee-steam-one" />
        <span className="coffee-steam coffee-steam-two" />
        <Coffee size={13} aria-hidden="true" />
        <span className="coffee-sparkle" />
      </span>
      <span className="coffee-label" aria-hidden="true">
        {COFFEE_LINK_TEXT.split("").map((letter, index) => (
          <span
            className={letter === " " ? "coffee-letter coffee-letter-space" : "coffee-letter"}
            key={`${letter}-${index}`}
            style={{ "--coffee-letter-index": index } as CSSProperties}
          >
            {letter}
          </span>
        ))}
      </span>
    </a>
  );
}
