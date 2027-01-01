// Which mesher makes the mesh of a study, and what the mesh of ours needs said.
// docs/architecture/mesher.md lists what still goes to Gmsh.
import type { MeshMaker, Study } from "@openfea/schema";
import type { StepFaceRegistry } from "./stepFaces";
import type { MesherName, MeshWorkerResults } from "./workers/meshProtocol";

/** Why Gmsh made a mesh: a fixed word, and the end of a sentence that starts with "because". */
export type GmshReason = NonNullable<MeshMaker["reason"]>;

const MESHER_SOURCES: Record<MesherName, string> = { openfea: "wasm_openfea", gmsh: "wasm_gmsh" };

export const meshSourceOf = (mesher: MesherName) => MESHER_SOURCES[mesher];

/** Who made this mesh of the part. Undefined for a block grid and for an estimate. */
export function mesherOf(summary: { source?: string } | undefined): MesherName | undefined {
  return (Object.keys(MESHER_SOURCES) as MesherName[]).find((mesher) => MESHER_SOURCES[mesher] === summary?.source);
}

/** Whether the nodes and elements were counted on a mesh, and are no estimate. */
export function hasCountedMesh(summary: { source?: string } | undefined): boolean {
  return summary?.source === "core_solver" || mesherOf(summary) !== undefined;
}

/** What our mesher can not do yet for this study. Null when it is worth asking. */
export function whyNotOurMesher(study: Study, registry: Pick<StepFaceRegistry, "meshes">, units: "mm" | "m"): GmshReason | null {
  if (registry.meshes.filter(({ positions }) => positions.length >= 3).length !== 1) return { code: "several-bodies", message: "the file has several bodies" };
  if (study.meshSettings.localSizing?.length) return { code: "local-sizes", message: "the study has local sizes" };
  if (study.contacts.length) return { code: "connections", message: "the study has connections" };
  if (units !== "mm") return { code: "units", message: "the part is not in millimetres" };
  return null;
}

/** What our mesher said when it gave no mesh. The words are its own, and go to the log. */
export function refusalOf(error: unknown): GmshReason {
  const { name, message, code } = Object(error) as { name?: string; message?: string; code?: unknown };
  // Its message has advice for a mesh that nobody gets, and Gmsh makes one.
  if (name === "MeshQualityError") return { code: "flat-elements", message: "the worst element of ours is almost flat" };
  return { code: typeof code === "string" ? code : "stopped", message: `ours gave none: ${(message || "no reason given").replace(/\.$/, "").slice(0, 1_000)}` };
}

/** Whether somebody stopped the mesher. When its time ran out, Gmsh may still do it. */
export function wasStopped(error: unknown): boolean {
  const { name, code } = Object(error) as { name?: string; code?: unknown };
  return name === "AbortError" && code !== "timeout";
}

/** From here on the documents say that a result is wrong and not only a little stiff. */
const TOO_STIFF = 0.05;
/** The one bar measured below it buckled at the right load. */
const PANEL_IS_RIGHT_BELOW = 0.1;

type Stretching = NonNullable<MeshWorkerResults["meshStepFile"]["stretching"]>;

/** What longer elements along the straight pieces of a part do to the results of this study. */
export function stretchingNotes({ factor, twist, walls, panel, neededNodes, maxNodes }: Stretching, study: Pick<Study, "type">, sizeMm: number): string[] {
  const count = (nodes: number) => nodes.toLocaleString("en-US");
  const percent = (share: number) => `${Math.round(100 * share)}%`;
  const notes = [
    `A mesh at ${Number(sizeMm.toPrecision(3))} mm would need ${neededNodes ? `about ${count(neededNodes)} nodes, more than the ${count(maxNodes)}` : `more than the ${count(maxNodes)} nodes`} that can be solved here, `
      + `so the elements are up to ${Number(factor.toPrecision(2))} times longer along the straight pieces of the part.`
  ];
  // Heat flows through long elements as through short ones.
  if (study.type === "steady_state_thermal") return notes;
  notes[0] += " The stress around a load or support in the middle of such a piece is less exact.";
  if (twist > TOO_STIFF) notes.push(`These long elements make the part up to ${percent(twist)} too stiff in twist. Where a load twists it, it turns further than shown. A shorter part or thicker walls help.`);
  if (walls > TOO_STIFF) notes.push(`These long elements make thin walls up to ${percent(walls)} too stiff where they bend across the part. Where something presses on such a wall, it bends further than shown and its stress is higher.`);
  if (study.type === "linear_buckling") {
    notes.push(panel >= PANEL_IS_RIGHT_BELOW
      ? "These long elements do not follow the buckles of thin walls. In checks the load at which such walls buckle came out 11 to 72% too high. The load at which the whole part buckles is right."
      : "Where a thin or curved wall buckles before the whole part does, these long elements can give a load that is too high.");
  }
  return notes;
}
