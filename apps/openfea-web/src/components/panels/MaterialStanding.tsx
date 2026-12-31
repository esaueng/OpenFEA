import type { CSSProperties } from "react";
import type { Material } from "@openfea/schema";
import type { MaterialProperty } from "@openfea/study-core";

/**
 * Where a material stands among all that can be chosen, from the least to the most. Materials differ by a
 * hundred times and more, so equal steps are equal factors.
 */
export function MaterialStanding({ material, property, materials }: { material: Material; property: MaterialProperty; materials: readonly Material[] }) {
  const values = materials.flatMap((item) => (item[property]! > 0 ? [item[property]!] : []));
  const value = material[property];
  if (!value || !(value > 0) || values.length < 2) return null;
  const [least, most] = [Math.log(Math.min(...values)), Math.log(Math.max(...values))];
  if (!(most > least)) return null;
  const at = (item: number) => ((Math.log(item) - least) / (most - least)).toFixed(4);
  return (
    <span className="material-standing" aria-hidden="true">
      {[...new Set(values.map(at))].map((share) => <i key={share} style={{ "--at": share } as CSSProperties} />)}
      <b style={{ "--at": at(value) } as CSSProperties} />
    </span>
  );
}
