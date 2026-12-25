// Parts, supports and loads for the tests of freeMotion.ts, and what a real run
// makes of them: meshed and solved the way the app does it.
import { readFileSync } from "node:fs";
import { geometrySourceForStudy } from "@openfea/core-adapter";
import { trySolveOpenFeaCoreStudy } from "@openfea/core-adapter/solve";
import { StudySchema, type Constraint, type DisplayModel, type Load, type Study, type SupportedStudyType } from "@openfea/schema";
import { generateMesh, loadSampleProject, type SampleModelId } from "./lib/api";
import { generateWasmMeshForStudy } from "./lib/wasmMeshing";
import { deriveStudyForType } from "./state/studyCommands";
import { stepFaceRegistryFromBase64, type StepFaceRegistry } from "./stepFaces";

export type Vec3 = [number, number, number];
export interface Part { displayModel: DisplayModel; registry: StepFaceRegistry | null; meshSizeMm: number }

export async function stepPart(step: string, meshSizeMm: number): Promise<Part> {
  const contentBase64 = Buffer.from(step, "utf8").toString("base64");
  const registry = await stepFaceRegistryFromBase64(contentBase64);
  const [x, y, z] = registry.bounds.max.map((value, axis) => value - registry.bounds.min[axis]!) as Vec3;
  return {
    registry,
    meshSizeMm,
    displayModel: {
      id: "display-uploaded", name: "part.step", bodyCount: registry.meshes.length, dimensions: { x, y, z, units: "mm" },
      faces: registry.displayFaces, nativeCad: { format: "step", filename: "part.step", contentBase64 }
    }
  };
}

export const fixturePart = (name: string, meshSizeMm: number) =>
  stepPart(readFileSync(new URL(`../../../libs/openfea-mesh-intake/fixtures/${name}.step`, import.meta.url), "utf8"), meshSizeMm);

export async function samplePart(sample: SampleModelId, meshSizeMm: number): Promise<Part> {
  return { displayModel: (await loadSampleProject(sample, "static_stress")).displayModel, registry: null, meshSizeMm };
}

/** The face of a STEP part by its number, as its faces are listed in the file. */
export const face = (number: number) => `step-face-${number}`;

type Entry<T> = { on: string | string[] } & T;
export type Support = Entry<{ type: Constraint["type"]; parameters?: Record<string, unknown> }>;
export type Push = Entry<{ type: Load["type"]; parameters: Record<string, unknown> }>;

export const fixed = (on: Support["on"], ...components: string[]): Support => ({ on, type: "fixed", parameters: components.length ? { components } : {} });
export const symmetry = (on: Support["on"]): Support => ({ on, type: "symmetry" });
export const elastic = (on: Support["on"], normal: number, tangential = 0): Support => ({ on, type: "elastic_support", parameters: { normalStiffness: normal, tangentialStiffness: tangential, units: "N/m^3" } });
export const moved = (on: Support["on"], component: string, value = 0): Support => ({ on, type: "prescribed_displacement", parameters: { component, value, units: "mm" } });
export const force = (on: Push["on"], direction: Vec3, value = 100): Push => ({ on, type: "force", parameters: { value, units: "N", direction } });
export const forceWithoutSize = (on: Push["on"], direction: Vec3): Push => ({ on, type: "force", parameters: { units: "N", direction } });
export const pressure = (on: Push["on"], value = 1): Push => ({ on, type: "pressure", parameters: { value, units: "MPa", direction: [0, 0, 0], directionMode: "Opposite normal" } });

export interface Setup { supports: Support[]; loads?: Push[]; type?: SupportedStudyType; contacts?: Array<Partial<Study["contacts"][number]> & { type: string; source: string; target: string }>; patch?: Partial<Study> }

export function studyOf({ displayModel, meshSizeMm }: Part, { supports, loads = [], type = "static_stress", contacts = [], patch }: Setup): Study {
  const entry = <T,>({ on, ...rest }: Entry<T>, id: string) => {
    const [selectionRef, ...selectionRefs] = [on].flat();
    return { ...rest, id, selectionRef, ...(selectionRefs.length ? { selectionRefs } : {}), status: "complete" };
  };
  const study = StudySchema.parse({
    id: "study", projectId: "project", name: "Static", type: "static_stress", geometryScope: [],
    materialAssignments: [{ id: "steel", materialId: "mat-steel", selectionRef: "body", parameters: {}, status: "complete" }],
    namedSelections: displayModel.faces.map(({ id, label }) => ({
      id, name: label, entityType: "face", fingerprint: id, geometryRefs: [{ bodyId: "body-uploaded", entityType: "face", entityId: id, label }]
    })),
    contacts: contacts.map((contact, index) => ({ id: `contact-${index}`, ...contact })),
    constraints: supports.map((support, index) => entry({ parameters: {}, ...support }, `support-${index}`)),
    loads: loads.map((load, index) => entry(load, `load-${index}`)),
    meshSettings: { preset: "medium", status: "not_started", targetSizeMm: meshSizeMm },
    solverSettings: {}
  });
  const derived = type === "static_stress" ? study : { ...deriveStudyForType(study, type, { id: "study", name: type }), constraints: study.constraints, loads: study.loads };
  return { ...derived, ...patch } as Study;
}

const meshes = new Map<string, Promise<Study["meshSettings"]>>();

/** One mesh serves every study of a part that joins its bodies the same way. */
async function meshed({ displayModel, registry }: Part, study: Study): Promise<Study> {
  // The bodies that are meshed depend on what they carry and where they are held.
  const carries = study.loads.some(({ parameters }) => parameters.payloadObject);
  const bare = carries ? study : { ...study, constraints: [], loads: [] };
  const key = JSON.stringify([displayModel.nativeCad?.contentBase64 ?? displayModel.id, bare.contacts, bare.meshSettings.targetSizeMm, bare.constraints, bare.loads]);
  if (!meshes.has(key)) {
    meshes.set(key, (async () => {
      const result = registry
        ? await generateWasmMeshForStudy({ study: bare, displayModel, geometry: geometrySourceForStudy(study, displayModel) })
        : await generateMesh(study.id, "coarse", bare, displayModel);
      if (!result) throw new Error("The part was not meshed.");
      return result.study.meshSettings;
    })());
  }
  return { ...study, meshSettings: await meshes.get(key)! };
}

const FREE_TO_MOVE = new Set(["singular-system", "unconstrained", "insufficient-modal-constraints", "insufficient-buckling-constraints"]);

/** The highest stress of a run, in MPa. */
export async function highestStress(part: Part, study: Study): Promise<number> {
  const outcome = trySolveOpenFeaCoreStudy({ study: await meshed(part, study), runId: "run", displayModel: part.displayModel });
  if (!outcome.ok) throw new Error(outcome.reason);
  const { summary } = outcome.result;
  if (!("maxStress" in summary)) throw new Error("This analysis has no stress.");
  return summary.maxStress;
}

/** What a run says: "held", or free with the outcome; another reason to stop is given in words. */
export async function runOutcome(part: Part, study: Study): Promise<string> {
  let outcome: ReturnType<typeof trySolveOpenFeaCoreStudy>;
  try {
    outcome = trySolveOpenFeaCoreStudy({ study: await meshed(part, study), runId: "run", displayModel: part.displayModel });
  } catch (error) {
    return `stops: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (!outcome.ok) return outcome.code && FREE_TO_MOVE.has(outcome.code) ? "refused" : `stops: ${outcome.reason}`;
  return JSON.stringify(outcome.result.summary).includes("unconstrained-motion") ? "accepted" : "held";
}
