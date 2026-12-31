import type { MeshQuality } from "@openfea/schema";

/** Elements along the long side. Each step is about as much finer as the real one looks. */
const CELLS: Record<MeshQuality, number> = { coarse: 2, medium: 3, fine: 5, ultra: 8 };
const SIDE = 40;
const INSET = 1;

/** Squares cut into triangles, with the cut turned from one to the next as a mesher does. */
function linesOf(cells: number): string {
  const step = (SIDE - 2 * INSET) / cells;
  const at = (index: number) => (INSET + index * step).toFixed(2);
  const grid = Array.from({ length: cells - 1 }, (_, index) => `M${at(index + 1)} ${at(0)}V${at(cells)}M${at(0)} ${at(index + 1)}H${at(cells)}`);
  const cuts = Array.from({ length: cells * cells }, (_, index) => {
    const [column, row] = [index % cells, Math.floor(index / cells)];
    return (column + row) % 2 ? `M${at(column)} ${at(row)}L${at(column + 1)} ${at(row + 1)}` : `M${at(column + 1)} ${at(row)}L${at(column)} ${at(row + 1)}`;
  });
  return [...grid, ...cuts].join("");
}

const PICTURES = Object.fromEntries(Object.entries(CELLS).map(([preset, cells]) => [preset, linesOf(cells)])) as Record<MeshQuality, string>;

/** How fine a mesh is, next to the others. Not the mesh of this part. */
export function MeshPresetPicture({ preset }: { preset: MeshQuality }) {
  return (
    <svg className="mesh-preset-picture" viewBox={`0 0 ${SIDE} ${SIDE}`} aria-hidden="true">
      <rect x={INSET} y={INSET} width={SIDE - 2 * INSET} height={SIDE - 2 * INSET} rx="2" />
      <path d={PICTURES[preset]} />
    </svg>
  );
}
