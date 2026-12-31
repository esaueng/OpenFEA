/** The app's `scale-100k`: a STEP file, its faces found and named by the app. */
import { readFileSync } from "node:fs";
import occtimportjs from "occt-import-js";
import { BROWSER_SOLVE_LIMITS } from "@openfea/solve-pipeline/limits";
import { buildStepFaceRegistry } from "../../../apps/openfea-web/src/stepFaces";
import { STEP_PROOF_LOAD_NEWTONS, stepProofScenario } from "../../../apps/openfea-web/src/workers/stepProofScenario";
import { meshStep, repositoryFile } from "./mesher";
import { appTolerance } from "./parts";
import { sizes } from "./sizes";
import { intake, requireFaces, solve } from "./solve";

/** What the app asks Gmsh for in this case, in mm. */
const SIZE = 2.22;
/** The least that the app takes for this case. */
const LEAST_UNKNOWNS = 90_000;

const step = readFileSync(repositoryFile("libs/openfea-mesh-intake/fixtures/box-with-bore.step"));
const occt = await occtimportjs();
const registry = buildStepFaceRegistry(occt.ReadStepFile(step, null).meshes ?? []);
const { study, displayModel } = stepProofScenario(registry, { filename: "box-with-bore.step", contentBase64: step.toString("base64") });
const faces = registry.faces.map(({ area, centroid }) => ({ area, center: centroid }));

// There is no stress to compare, so refining would show nothing. 0.9 times the
// size is left out, because it would take the most time by far.
sizes("`scale-100k`", "2.22", (factor) => {
  const artifact = intake(meshStep(step, { size: SIZE * factor, minSize: 0, elementsPerCircle: 0 }), 1);
  requireFaces(artifact, faces, 1);
  const unknowns = artifact.nodes.coordinates.length;
  if (unknowns < LEAST_UNKNOWNS || unknowns > BROWSER_SOLVE_LIMITS.maxDofs) throw new Error(`The mesh has ${unknowns} unknowns, which is not what this case is about.`);
  const { summary } = solve(study, displayModel, artifact);
  return {
    nodes: artifact.metadata.nodeCount,
    displacement: summary.maxDisplacement,
    readings: [{ quantity: "Reaction", value: summary.reactionForce, units: "N", reference: STEP_PROOF_LOAD_NEWTONS, tolerance: appTolerance("scale-100k", "reaction") }]
  };
}, { nearby: [0.95, 1, 1.05, 1.1], refine: false });
