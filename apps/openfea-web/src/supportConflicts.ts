import { displayComponentToSolverFrame } from "@openfea/core-adapter";
import { fixedSupportComponents, SUPPORT_COMPONENTS, type Constraint, type DisplayModel, type Study, type SupportComponent } from "@openfea/schema";
import { missingQuantity, selectionRefsFor } from "@openfea/study-core";
import { selectionFaceIds } from "./namedSelections";
import { assemblyOf } from "./partAssembly";
import type { PartShape } from "./partShape";
import type { StepFaceRegistry } from "./stepFaces";
import { displayFacesForEntry, facesInGlobalAxes, symmetryCheckForFaces } from "./supportDescriptions";

/** Two supports that a run refuses together: they move the same place along a global axis by different distances. */
export interface SupportConflict {
  supportIds: readonly [string, string];
  component: SupportComponent;
}

/** Distances in mm that the solver takes for the same one. */
const SAME = 1e-9;

/** The first two supports that contradict each other. Faces that share an edge or a corner share the nodes of the mesh there. */
export function supportConflictOf(study: Study, displayModel: DisplayModel, shape: PartShape, registry: StepFaceRegistry | null): SupportConflict | null {
  if (!study.constraints.some(({ type }) => type === "prescribed_displacement")) return null;
  const supports = study.constraints.flatMap((support) => {
    const components = heldComponents(support, study, displayModel);
    if (!components?.length || missingQuantity(support)) return [];
    const distance = support.type === "prescribed_displacement" ? Number(support.parameters.value) : 0;
    return [{ id: support.id, components, distance, faces: selectionRefsFor(support).flatMap((ref) => selectionFaceIds(study, ref)) }];
  });
  let assembly: ReturnType<typeof assemblyOf> | undefined;
  /** Bodies that touch without a connection become one in the mesh. */
  const areJoined = (one: string, other: string): boolean => {
    const bodies = [one, other].map((id) => shape.face(id)?.body);
    if (bodies[0] === bodies[1]) return true;
    assembly ??= assemblyOf(study, shape, registry);
    const [first, second] = bodies.map((body) => (body === undefined ? undefined : assembly?.indexOf(body)));
    return first !== undefined && first === second;
  };
  for (const [index, one] of supports.entries()) for (const other of supports.slice(index + 1)) {
    if (!(Math.abs(one.distance - other.distance) > SAME)) continue;
    const component = one.components.find((axis) => other.components.includes(axis));
    if (component && one.faces.some((face) => other.faces.some((neighbour) => areJoined(face, neighbour) && shape.meet(face, neighbour)))) {
      // The one that moves is the likelier slip.
      return { supportIds: other.distance ? [one.id, other.id] : [other.id, one.id], component };
    }
  }
  return null;
}

/** The global axes along which a support holds every point of its faces at one distance. Null for one that does not, or does not say. */
export function heldComponents(support: Constraint, study: Study, displayModel: DisplayModel): SupportComponent[] | null {
  switch (support.type) {
    case "fixed":
      return fixedSupportComponents(support).map((component) => displayComponentToSolverFrame(component, displayModel));
    case "prescribed_displacement":
      return SUPPORT_COMPONENTS.filter((component) => component === support.parameters.component);
    case "symmetry": {
      const check = symmetryCheckForFaces(facesInGlobalAxes(displayFacesForEntry(study, displayModel, support), displayModel));
      return check?.ok ? [check.component] : null;
    }
    default:
      return null;
  }
}
