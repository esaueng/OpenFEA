import type { Constraint, DisplayModel, SupportComponent } from "@openfea/schema";
import { fixedSupportComponents, SUPPORT_COMPONENTS } from "@openfea/schema";
import { swapComponentFrame } from "../../../supportDescriptions";

/**
 * The directions a fixed support holds, along the global axes. One that holds
 * only some leaves the part free along the others, for a plane it mirrors about
 * or a slider.
 */
export function HeldDirections({ support, displayModel, onChange }: {
  support: Constraint;
  displayModel: DisplayModel;
  /** The components as they are stored, and in words. */
  onChange: (components: SupportComponent[], shown: string) => void;
}) {
  const held = swapComponentFrame(fixedSupportComponents(support), displayModel);
  return (
    <div className="field" role="group" aria-label="Held directions">
      <span>Held directions</span>
      <div className="segmented held-directions">
        {SUPPORT_COMPONENTS.map((component) => {
          const pressed = held.includes(component);
          const last = pressed && held.length === 1;
          return (
            <button
              key={component}
              type="button"
              aria-pressed={pressed}
              aria-disabled={last || undefined}
              title={last ? "A support holds at least one direction" : undefined}
              className={pressed ? "active" : undefined}
              onClick={() => {
                if (last) return;
                const next = SUPPORT_COMPONENTS.filter((candidate) => (candidate === component ? !pressed : held.includes(candidate)));
                onChange(swapComponentFrame(next, displayModel), next.length === SUPPORT_COMPONENTS.length ? "all directions" : next.map((axis) => axis.toUpperCase()).join(" and "));
              }}
            >
              <b data-axis={component.toUpperCase()}>{component.toUpperCase()}</b>
            </button>
          );
        })}
      </div>
    </div>
  );
}
