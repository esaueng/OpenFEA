import { expect, test } from "vitest";
import { validationBenchmark } from "../../../apps/openfea-web/src/validation/benchmarkRegistry";
import { CANTILEVER, CANTILEVER_SIZE, PLATE } from "./cases";
import { measureBeam, measurePipe, measurePlate } from "./parts";
import { sizes } from "./sizes";
import { cantilever, plateWithHole } from "./theory";

test("theory gives the references of the app", () => {
  const reference = (id: "cantilever-static" | "plate-with-hole", metric: string) =>
    validationBenchmark(id).releaseBaseline.metrics.find((candidate) => candidate.id === metric)?.reference;
  expect(cantilever(CANTILEVER).tip).toBeCloseTo(reference("cantilever-static", "tip-displacement")!, 4);
  expect(cantilever(CANTILEVER).bendingAt(CANTILEVER.length / 2)).toBeCloseTo(reference("cantilever-static", "bending-stress")!, 2);
  expect(plateWithHole(PLATE).kt).toBeCloseTo(reference("plate-with-hole", "kt")!, 3);
});

sizes("`validation-cantilever`", "9.16", (factor) => measureBeam("validation-cantilever", CANTILEVER, CANTILEVER_SIZE * factor));
sizes("`validation-plate`", "6, 1.5 at the hole", (factor) => measurePlate("validation-plate", PLATE, factor));
sizes("`thick-pipe`", "4.12", (factor) => measurePipe(factor));
