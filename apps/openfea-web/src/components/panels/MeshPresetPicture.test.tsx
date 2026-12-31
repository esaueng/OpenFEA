import type { MeshQuality } from "@openfea/schema";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { MeshPresetPicture } from "./MeshPresetPicture";

test("each finer mesh has more elements in its picture, all within its frame", () => {
  const pictures = (["coarse", "medium", "fine", "ultra"] as MeshQuality[]).map((preset) => renderToStaticMarkup(<MeshPresetPicture preset={preset} />));
  const lines = pictures.map((picture) => picture.match(/M/g)!.length);
  expect(lines).toEqual([...lines].sort((one, other) => one - other));
  expect(new Set(lines).size).toBe(4);
  for (const picture of pictures) {
    const numbers = [.../ d="([^"]+)"/.exec(picture)![1]!.matchAll(/[\d.]+/g)].map(([number]) => Number(number));
    expect(Math.min(...numbers)).toBeGreaterThanOrEqual(1);
    expect(Math.max(...numbers)).toBeLessThanOrEqual(39);
  }
});
