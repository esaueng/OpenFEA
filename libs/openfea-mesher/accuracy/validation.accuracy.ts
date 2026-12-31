import { expect, test } from "vitest";
import { validationBenchmark } from "../../../apps/openfea-web/src/validation/benchmarkRegistry";
import { measureBeam, measurePipe, measurePlate } from "./parts";
import { sizes } from "./sizes";
import { cantilever, plateWithHole } from "./theory";

/** The app's `cantilever-static` and `plate-with-hole`, whose constants it does not export. */
const CANTILEVER = { length: 180, side: 24, force: 500 };
const PLATE = { length: 120, width: 60, thickness: 6, hole: 15, force: 1000 };
/** What the app gives the cantilever with its medium preset, in mm. */
const CANTILEVER_SIZE = 9.16;

test("theory gives the references of the app", () => {
  const reference = (id: "cantilever-static" | "plate-with-hole", metric: string) =>
    validationBenchmark(id).releaseBaseline.metrics.find((candidate) => candidate.id === metric)?.reference;
  expect(cantilever(CANTILEVER).tip).toBeCloseTo(reference("cantilever-static", "tip-displacement")!, 4);
  expect(cantilever(CANTILEVER).bendingAt(CANTILEVER.length / 2)).toBeCloseTo(reference("cantilever-static", "bending-stress")!, 2);
  expect(plateWithHole(PLATE).kt).toBeCloseTo(reference("plate-with-hole", "kt")!, 3);
});

sizes("`validation-cantilever`", "9.16", (factor) => measureBeam("validation-cantilever", CANTILEVER, CANTILEVER_SIZE * factor));
sizes("`validation-plate`", "6, 1.5 at the hole", (factor) => measurePlate("validation-plate", PLATE, factor));
sizes("`thick-pipe`", "4.12", measurePipe);
