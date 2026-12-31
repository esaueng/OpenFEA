import type { Material } from "@openfea/schema";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { MaterialStanding } from "./MaterialStanding";

const of = (yieldStrength: number) => ({ id: String(yieldStrength), yieldStrength }) as Material;
const library = [of(10e6), of(100e6), of(1000e6)];
const draw = (material: Material, materials = library) => renderToStaticMarkup(<MaterialStanding material={material} property="yieldStrength" materials={materials} />);
const at = (html: string, tag: string) => [...html.matchAll(new RegExp(`<${tag} style="--at:([\\d.]+)`, "g"))].map(([, share]) => Number(share));

test("equal factors are equal steps, from the least to the most", () => {
  const html = draw(library[1]!);
  expect(at(html, "i")).toEqual([0, 0.5, 1]);
  expect(at(html, "b")).toEqual([0.5]);
});

test("there is no line without a value, or with nothing to stand among", () => {
  expect(draw(of(0))).toBe("");
  expect(draw(library[0]!, [library[0]!])).toBe("");
  expect(draw(library[0]!, [library[0]!, { ...library[0]!, id: "same" }])).toBe("");
});
