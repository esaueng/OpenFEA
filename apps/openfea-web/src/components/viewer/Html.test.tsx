// @vitest-environment happy-dom
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Html } from "./Html";

const canvas = document.createElement("canvas");
const portals: unknown[] = [];

vi.mock("@react-three/fiber", () => ({ useThree: (select: (state: unknown) => unknown) => select({ gl: { domElement: canvas } }) }));
vi.mock("@react-three/drei", () => ({ Html: ({ portal }: { portal: unknown }) => { portals.push(portal); return null; } }));

afterEach(cleanup);

test("a label has one container for as long as the canvas lives", () => {
  // The peak callout used to disappear when the workspace opened with results on screen.
  const container = document.createElement("div");
  container.appendChild(canvas);
  const { rerender } = render(<Html>Peak</Html>);
  rerender(<Html>Peak 2</Html>);
  expect(portals[0]).toEqual({ current: container });
  expect(new Set(portals).size).toBe(1);
});

test("the viewer uses it instead of drei's", () => {
  const files = readdirSync(resolve(__dirname, ".."), { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".tsx") && !file.includes(".test."));
  const fromDrei = files.filter((file) => /import\s*\{[^}]*\bHtml\b[^}]*\}\s*from\s*"@react-three\/drei"/.test(readFileSync(resolve(__dirname, "..", file), "utf8")));
  expect(fromDrei).toEqual(["viewer/Html.tsx"]);
});
