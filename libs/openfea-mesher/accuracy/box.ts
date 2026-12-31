/** The part of the app's `scale-100k`: a STEP file, its faces found and named by the app. */
import { readFileSync } from "node:fs";
import type { Study } from "@openfea/schema";
import occtimportjs from "occt-import-js";
import { BROWSER_SOLVE_LIMITS } from "@openfea/solve-pipeline/limits";
import { buildStepFaceRegistry } from "../../../apps/openfea-web/src/stepFaces";
import { STEP_PROOF_LOAD_NEWTONS, stepProofScenario } from "../../../apps/openfea-web/src/workers/stepProofScenario";
import { meshStep, repositoryFile } from "./mesher";
import { appTolerance, type Fault } from "./parts";
import type { Measured } from "./sizes";
import { intake, requireFaces, solve, type Acting } from "./solve";

/** What the app asks Gmsh for in this case, in mm. */
const SIZE = 2.22;
/** The least that the app takes for this case. */
const LEAST_UNKNOWNS = 90_000;

/**
 * A block of 60 x 40 x 20 mm with a bore of 6 mm radius through its height. It
 * is held at x = 0 and pressed down on the top around the bore, as the names
 * and the comments of `stepProofScenario` say.
 */
const ACTING: Acting = {
  load: { area: 60 * 40 - Math.PI * 6 ** 2, center: [30, 20, 20], force: [0, 0, -STEP_PROOF_LOAD_NEWTONS] },
  supports: [{ area: 40 * 20, center: [0, 20, 10], components: ["x", "y", "z"] }]
};

const step = readFileSync(repositoryFile("libs/openfea-mesh-intake/fixtures/box-with-bore.step"));
const occt = await occtimportjs();
const registry = buildStepFaceRegistry(occt.ReadStepFile(step, null).meshes ?? []);
const { study, displayModel } = stepProofScenario(registry, { filename: "box-with-bore.step", contentBase64: step.toString("base64") });
const faces = registry.faces.map(({ area, centroid }) => ({ area, center: centroid }));

export function measureBox(factor: number, fault: Pick<Fault, "study" | "model"> = {}): Measured {
  const artifact = intake(meshStep(step, { size: SIZE * factor, minSize: 0, elementsPerCircle: 0 }), 1);
  requireFaces(artifact, faces, 1);
  const unknowns = artifact.nodes.coordinates.length;
  if (unknowns < LEAST_UNKNOWNS || unknowns > BROWSER_SOLVE_LIMITS.maxDofs) throw new Error(`The mesh has ${unknowns} unknowns, which is not what this case is about.`);
  const { summary } = solve(fault.study?.(study as Study) ?? study, displayModel, artifact, ACTING, fault.model);
  return {
    nodes: artifact.metadata.nodeCount,
    displacement: summary.maxDisplacement,
    readings: [{ quantity: "Reaction", value: summary.reactionForce, units: "N", reference: STEP_PROOF_LOAD_NEWTONS, tolerance: appTolerance("scale-100k", "reaction") }]
  };
}
