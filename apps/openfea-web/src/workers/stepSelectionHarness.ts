// Real-browser regression harness for STEP face selection across the two
// production display paths introduced by PR #79:
// - detailed viewport tessellation, with edge overlays and picking;
// - balanced result-playback tessellation, without the expensive edge overlay.
//
// The harness generates exact analytic cylinders at multiple model scales,
// raycasts their cylindrical wall and top face in a browser, assigns those
// persistent face references to a support/load, and proves that both LODs map
// the hits back to the same B-rep identities and fingerprints.
//
// Multi-pick (plan 036 R1.2): at each LOD the two raycast hits are fed through
// the viewer's own pick seam as Ctrl-click and Cmd-click (resolveStepPickFaceId,
// pickIntentForModifiers, applyFacePick), saved as a named selection, reused by
// a support and a load, and toggled off again. Both LODs must produce the same
// two B-rep identities and the same persisted named selection.
//
// Other ways to pick: the wall and the top are clicked on a bent result over a
// surface of its own, and the bottom is reached as the face behind the top and
// as the one that is not in sight. Each gives the face a plain click gives.
//
// Beside an edge: at the rim of each cylinder and of the hole of a STEP file, a
// click on either side takes the face that is seen there.
import type { ThreeEvent } from "@react-three/fiber";
import * as THREE from "three";
import type { Study } from "@openfea/schema";
import boxWithBoreStep from "../../../../libs/openfea-mesh-intake/fixtures/box-with-bore.step?raw";
import { buildParametricPartStep } from "@openfea/step";
import {
  buildStepFaceRegistry,
  resolvePickedStepFace,
  stepFaceIdForMeshTriangle,
  stepFaceRecordForId,
  stepSupportFaceIdForPickedFace,
  type StepFaceRecord,
  type StepFaceRegistry
} from "../stepFaces";
import { applyFacePick, EMPTY_WORKING_SELECTION, pickIntentForModifiers, resolveStepPickFaceId, workingSelectionFaceIds, type StepPickApi } from "../components/viewer/selection";
import { facesOnLine, facesTurnedAway } from "../components/viewer/picking/partSight";
import { eventOnPart } from "../components/viewer/picking/pickOnResult";
import { ResultSurfaceView } from "../components/viewer/results/resultSurfaceView";
import { partFaces, solvedFaces } from "../components/viewer/results/solvedFaces";
import { createNamedFaceSelection, faceSelectionLookup, namedSelectionFacesFor, parseFaceSetFingerprint } from "../namedSelections";
import { assignedFaceTintsForStudy } from "../assignedFaceTints";
import type { SolverSurfaceMesh } from "../projectFile";
import { stepPreviewFromBase64 } from "../stepPreview";
import { readStepFile } from "../stepReader";
import { activeStepReader, stepReaderReport, type StepReader } from "../stepReaderChoice";
import type { StepDisplayLod } from "../stepDisplayTessellation";

const CYLINDER_DIAMETERS_MM = [1, 25, 500] as const;
const FIXTURE_CREATED_AT = new Date("2026-07-29T00:00:00Z");
const SUPPORT_SELECTION_ID = "selection-cylinder-wall";
const LOAD_SELECTION_ID = "selection-cylinder-top";

type PickedFace = {
  faceId: string;
  fingerprint: string;
};

type MultiPickProof = {
  /** Faces in the working selection after Ctrl-click wall, Cmd-click top. */
  faceIds: string[];
  /** The saved named selection: face IDs and per-face fingerprints in order. */
  namedSelection: { id: string; faceIds: string[]; faceFingerprints: string[]; fingerprint: string };
  /** Faces tinted once a support and a load reuse the named selection. */
  tintedFaceIds: string[];
  /** Faces left after Ctrl-clicking the wall again. */
  afterToggleOff: string[];
};

/** The faces picked in another way than by a click on the plain part, each beside the face such a click gives. */
type OtherPicksProof = {
  wallOnResult: PickedFace;
  topOnResult: PickedFace;
  behindTop: PickedFace;
  behindTopOnResult: PickedFace;
  notInSight: PickedFace;
};

/** The faces picked a little to either side of the rim where a cylinder meets a flat face. */
type RimPicks = { wall: string; flat: string };

type LodProof = {
  triangleCount: number;
  edgeSegmentCount: number;
  wall: PickedFace;
  top: PickedFace;
  bottom: PickedFace;
  multiPick: MultiPickProof;
  otherPicks: OtherPicksProof;
  besideRim: RimPicks;
};

export type StepSelectionScaleProof = {
  diameterMm: number;
  supportFaceId: string;
  loadFaceId: string;
  detailed: LodProof;
  balanced: LodProof;
};

export type StepSelectionProofResult = {
  ok: boolean;
  /** What reads STEP files on this page. */
  reader: StepReader;
  scales: StepSelectionScaleProof[];
  hole: { wallId: string; flatIds: string[]; detailed: RimPicks; balanced: RimPicks } | null;
  failures: string[];
};

export async function runStepSelectionProof(): Promise<StepSelectionProofResult> {
  const scales: StepSelectionScaleProof[] = [];
  const failures: string[] = [];

  for (const diameterMm of CYLINDER_DIAMETERS_MM) {
    try {
      const { stepText } = buildParametricPartStep(
        "cylinder",
        { diameter: diameterMm, height: diameterMm },
        { createdAt: FIXTURE_CREATED_AT }
      );
      requireCondition(stepText.includes("CYLINDRICAL_SURFACE"), `${diameterMm} mm fixture lost its exact cylindrical surface`);
      requireCondition(stepText.includes("CIRCLE"), `${diameterMm} mm fixture lost its exact circular edges`);

      const contentBase64 = btoa(stepText);
      const detailed = await inspectLod(contentBase64, stepText, "detailed");
      const wall = requireFace(
        detailed.registry.faces.find((face) => face.surfaceType === "cylindrical" && !face.cylinder?.interior),
        `${diameterMm} mm detailed cylindrical wall`
      );
      const top = requireFace(
        [...detailed.registry.faces]
          .filter((face) => face.surfaceType === "planar")
          .sort((left, right) => right.centroid[2] - left.centroid[2])[0],
        `${diameterMm} mm detailed top face`
      );
      const study = assignedCylinderStudy(wall, top);
      const supportSelection = requireSelection(study, study.constraints[0]?.selectionRef, "fixed support");
      const loadSelection = requireSelection(study, study.loads[0]?.selectionRef, "force load");

      const balanced = await inspectLod(contentBase64, stepText, "balanced");
      const proof: StepSelectionScaleProof = {
        diameterMm,
        supportFaceId: requireGeometryFaceId(supportSelection, "fixed support"),
        loadFaceId: requireGeometryFaceId(loadSelection, "force load"),
        detailed: pickedLodProof(detailed, wall, top, study),
        balanced: pickedLodProof(balanced, wall, top, study)
      };

      requireCondition(detailed.registry.faces.length === 3, `${diameterMm} mm detailed registry did not contain exactly three cylinder faces`);
      requireCondition(balanced.registry.faces.length === 3, `${diameterMm} mm balanced registry did not contain exactly three cylinder faces`);
      requireCondition(proof.detailed.edgeSegmentCount > 0, `${diameterMm} mm detailed viewport path did not include its edge overlay`);
      requireCondition(proof.balanced.edgeSegmentCount === 0, `${diameterMm} mm lightweight playback path retained an edge overlay`);
      requireCondition(
        proof.detailed.triangleCount > proof.balanced.triangleCount,
        `${diameterMm} mm balanced playback mesh was not lighter than the detailed viewport mesh`
      );
      requireMappedAssignment(proof.detailed.wall, supportSelection, "detailed cylindrical-wall support");
      requireMappedAssignment(proof.detailed.top, loadSelection, "detailed top-face load");
      requireMappedAssignment(proof.balanced.wall, supportSelection, "balanced cylindrical-wall support");
      requireMappedAssignment(proof.balanced.top, loadSelection, "balanced top-face load");
      for (const [lod, multiPick] of [["detailed", proof.detailed.multiPick], ["balanced", proof.balanced.multiPick]] as const) {
        requireMultiPick(multiPick, wall, top, `${diameterMm} mm ${lod}`);
      }
      requireCondition(JSON.stringify(proof.detailed.bottom) === JSON.stringify(proof.balanced.bottom), `${diameterMm} mm bottom face differed between display LODs`);
      for (const { otherPicks, wall: wallPick, top: topPick, bottom } of [proof.detailed, proof.balanced]) {
        const expected: OtherPicksProof = { wallOnResult: wallPick, topOnResult: topPick, behindTop: bottom, behindTopOnResult: bottom, notInSight: bottom };
        requireCondition(JSON.stringify(otherPicks) === JSON.stringify(expected), `${diameterMm} mm other picks gave ${JSON.stringify(otherPicks)}, expected ${JSON.stringify(expected)}`);
      }
      requireCondition(
        JSON.stringify(proof.detailed.multiPick) === JSON.stringify(proof.balanced.multiPick),
        `${diameterMm} mm multi-pick named selection differed between display LODs`
      );
      scales.push(proof);
    } catch (error) {
      failures.push(`${diameterMm} mm: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const hole = await holeProof().catch((error: unknown) => {
    failures.push(`hole: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  });

  return {
    ok: failures.length === 0 && scales.length === CYLINDER_DIAMETERS_MM.length,
    reader: activeStepReader,
    scales,
    hole,
    failures
  };
}

async function holeProof(): Promise<StepSelectionProofResult["hole"]> {
  const picksAt = async (lod: StepDisplayLod) => {
    const { object, registry } = await displayedPart(btoa(boxWithBoreStep), boxWithBoreStep, lod);
    const wall = requireFace(registry.faces.find(({ cylinder }) => cylinder?.interior), `${lod} hole wall`);
    try {
      return { registry, wall, picks: picksBesideRim(object, registry, wall) };
    } finally {
      disposeObjectTree(object);
    }
  };
  const { registry, wall, picks: detailed } = await picksAt("detailed");
  const flatIds = registry.faces.filter(({ surfaceType }) => surfaceType === "planar").map(({ faceId }) => faceId);
  return { wallId: wall.faceId, flatIds, detailed, balanced: (await picksAt("balanced")).picks };
}

const STEP_PICK_API: StepPickApi = { stepFaceIdForMeshTriangle, resolvePickedStepFace, stepSupportFaceIdForPickedFace };

type InspectedLod = {
  registry: StepFaceRegistry;
  triangleCount: number;
  edgeSegmentCount: number;
  wallPick: PickedFace;
  topPick: PickedFace;
  bottomPick: PickedFace;
  otherPicks: OtherPicksProof;
  besideRim: RimPicks;
};

async function displayedPart(
  contentBase64: string,
  stepText: string,
  lod: StepDisplayLod
): Promise<{ object: THREE.Group; registry: StepFaceRegistry }> {
  const imported = await readStepFile(contentBase64, new TextEncoder().encode(stepText), lod);
  requireCondition(imported.success, `${lod} import failed${imported.errorCode ? ` (${imported.errorCode})` : ""}`);
  const report = stepReaderReport();
  requireCondition(activeStepReader === "opencascade" || report?.reader === "remus", `${lod} part was not read with Remus: ${report?.reason ?? "no report"}`);
  const { object } = await stepPreviewFromBase64(contentBase64, "#63a9e5", {
    includeEdges: lod === "detailed",
    shareMaterials: lod === "balanced",
    lod
  });
  return { object, registry: buildStepFaceRegistry(imported.meshes ?? []) };
}

async function inspectLod(
  contentBase64: string,
  stepText: string,
  lod: StepDisplayLod
): Promise<InspectedLod> {
  const { object, registry } = await displayedPart(contentBase64, stepText, lod);
  try {
    return {
      registry,
      triangleCount: previewTriangleCount(object),
      edgeSegmentCount: previewEdgeSegmentCount(object),
      wallPick: raycastFace(object, registry, new THREE.Vector3(4, 0.17, 0.13), new THREE.Vector3(-1, 0, 0)),
      topPick: raycastFace(object, registry, new THREE.Vector3(0.23, 0.17, 4), new THREE.Vector3(0, 0, -1)),
      bottomPick: raycastFace(object, registry, new THREE.Vector3(0.23, 0.17, -4), new THREE.Vector3(0, 0, 1)),
      otherPicks: pickInOtherWays(object, registry),
      besideRim: picksBesideRim(object, registry, requireFace(registry.faces.find(({ cylinder }) => cylinder), `${lod} cylindrical wall`))
    };
  } finally {
    disposeObjectTree(object);
  }
}

/** Clicks at an angle of 45 degrees to the wall and to the flat face at the upper end of a cylinder, a fiftieth of its radius from their edge. */
function picksBesideRim(object: THREE.Group, registry: StepFaceRegistry, { centroid, cylinder }: StepFaceRecord): RimPicks {
  const { scale, offset } = registry.normalization;
  const { axis, radius, length, interior } = cylinder!;
  const up = new THREE.Vector3(...axis);
  const out = new THREE.Vector3(up.z, up.x, up.y).cross(up).normalize();
  const rim = new THREE.Vector3(...centroid).addScaledVector(up, length / 2).addScaledVector(out, radius).multiplyScalar(scale).add(new THREE.Vector3(...offset));
  const alongFlat = interior ? out : out.clone().negate();
  const way = alongFlat.clone().sub(up).normalize();
  const click = (direction: THREE.Vector3) => raycastFace(object, registry, rim.clone().addScaledVector(direction, 0.02 * radius * scale).addScaledVector(way, -4), way).faceId;
  return { wall: click(up.clone().negate()), flat: click(alongFlat) };
}

function pickedLodProof(
  inspected: InspectedLod,
  expectedWall: StepFaceRecord,
  expectedTop: StepFaceRecord,
  study: Study
): LodProof {
  requireCondition(inspected.wallPick.faceId === expectedWall.faceId, `wall raycast resolved ${inspected.wallPick.faceId}, expected ${expectedWall.faceId}`);
  requireCondition(inspected.topPick.faceId === expectedTop.faceId, `top raycast resolved ${inspected.topPick.faceId}, expected ${expectedTop.faceId}`);
  return {
    triangleCount: inspected.triangleCount,
    edgeSegmentCount: inspected.edgeSegmentCount,
    wall: inspected.wallPick,
    top: inspected.topPick,
    bottom: inspected.bottomPick,
    multiPick: multiPickProof(inspected, study),
    otherPicks: inspected.otherPicks,
    besideRim: inspected.besideRim
  };
}

/** The solver works in metres, and its surface has nodes of its own. */
const SOLVED_SIDES = 40;

/** Picks on a result that leans over by a tenth of its height, behind the top, and from where the bottom is not in sight. */
function pickInOtherWays(preview: THREE.Group, registry: StepFaceRegistry): OtherPicksProof {
  const part = partFaces("uploaded", registry)!;
  const picked = (faceId: string | undefined): PickedFace => {
    const record = faceId ? stepFaceRecordForId(registry, faceId) : undefined;
    requireCondition(record, `another way to pick gave ${faceId ?? "no face"}`);
    return { faceId: record.faceId, fingerprint: record.fingerprint };
  };

  const size = new THREE.Box3().setFromObject(preview).getSize(new THREE.Vector3());
  const { scale } = registry.normalization;
  const surfaceToDisplay = new THREE.Matrix4().makeScale(1000 * scale, 1000 * scale, 1000 * scale);
  const displayToSurface = surfaceToDisplay.clone().invert();
  const cylinder = new THREE.CylinderGeometry(size.x / 2, size.x / 2, size.z, SOLVED_SIDES, 4).rotateX(Math.PI / 2).applyMatrix4(displayToSurface);
  const positions = cylinder.getAttribute("position");
  const nodes = Array.from({ length: positions.count }, (_, node): [number, number, number] => [positions.getX(node), positions.getY(node), positions.getZ(node)]);
  const corners = Array.from(cylinder.index!.array);
  const surfaceMesh: SolverSurfaceMesh = {
    id: "solved", nodes, triangles: Array.from({ length: corners.length / 3 }, (_, triangle) => corners.slice(3 * triangle, 3 * triangle + 3) as [number, number, number]),
    nodeMap: nodes.map((_, node) => node), coordinateSpace: "solver"
  };
  const view = new ResultSurfaceView(surfaceMesh);
  const field = { runId: "run", location: "node" as const, surfaceMeshRef: surfaceMesh.id, values: nodes.map(() => 0), min: 0, max: 0, units: "m" };
  view.setDeformationScale(1);
  view.showFields({ ...field, id: "stress", type: "stress" }, { ...field, id: "displacement", type: "displacement", vectors: nodes.map(([, , z]) => [0.1 * z, 0, 0]) });
  view.mesh.applyMatrix4(surfaceToDisplay);
  view.mesh.updateMatrixWorld(true);
  const solved = solvedFaces(surfaceMesh, part, displayToSurface);

  const along = (from: [number, number, number], way: [number, number, number]) => {
    const raycaster = new THREE.Raycaster(new THREE.Vector3(...from), new THREE.Vector3(...way));
    return { ray: raycaster.ray, intersections: raycaster.intersectObject(view.mesh) };
  };
  const clickResult = (from: [number, number, number], way: [number, number, number]) => {
    const { ray, intersections } = along(from, way);
    const event = { ...intersections[0], ray, intersections } as unknown as ThreeEvent<MouseEvent>;
    const hit = eventOnPart(event, view.mesh, preview);
    return picked((hit && resolveStepPickFaceId(STEP_PICK_API, registry, { object: hit.object, faceIndex: hit.faceIndex }, { preferHoleWall: false, allowExactFallback: false })) ?? undefined);
  };
  try {
    // The top has moved to where the part without load has none.
    const beside = size.x / 2 + 0.03 * size.z;
    const down = along([0.23, 0.17, 4], [0, 0, -1]);
    const [, behindTop] = facesOnLine(part, down.ray, () => true);
    const [, behindTopOnResult] = [...new Set(down.intersections.map(({ faceIndex }) => solved.faceOf(faceIndex!)))];
    return {
      wallOnResult: clickResult([4, 0.17, 0.13], [-1, 0, 0]),
      topOnResult: clickResult([beside, 0, 4], [0, 0, -1]),
      behindTop: picked(behindTop),
      behindTopOnResult: picked(behindTopOnResult),
      notInSight: picked(facesTurnedAway(part, new THREE.Vector4(4, 4, 4, 1))[0])
    };
  } finally {
    view.dispose();
    cylinder.dispose();
  }
}

/**
 * Ctrl-click the wall, Cmd-click the top, save the two as a named selection,
 * reuse it in a support and a load, then Ctrl-click the wall off again — all
 * through the viewer's pick seam, on this LOD's own raycast hits and registry.
 */
function multiPickProof(inspected: InspectedLod, study: Study): MultiPickProof {
  const lookup = faceSelectionLookup(study);
  const wallClick = applyFacePick(EMPTY_WORKING_SELECTION, inspected.wallPick.faceId, pickIntentForModifiers({ ctrlKey: true }), lookup);
  requireCondition(wallClick.outcome === "primary", `Ctrl-click on the wall gave ${wallClick.outcome}, expected primary`);
  const topClick = applyFacePick(wallClick.selection, inspected.topPick.faceId, pickIntentForModifiers({ metaKey: true }), lookup);
  requireCondition(topClick.outcome === "added", `Cmd-click on the top gave ${topClick.outcome}, expected added`);
  const faceIds = workingSelectionFaceIds(topClick.selection, lookup);
  const faces = namedSelectionFacesFor(study, faceIds, inspected.registry.displayFaces, (faceId) => stepFaceRecordForId(inspected.registry, faceId)?.fingerprint);
  const created = createNamedFaceSelection(study, "Wall and top", faces, "multi-pick-proof");
  if (!created.ok) throw new Error(`named selection was refused: ${created.error}`);
  const reused = {
    ...study,
    namedSelections: created.namedSelections,
    constraints: [{ ...study.constraints[0]!, selectionRef: created.selection.id }],
    loads: [{ ...study.loads[0]!, selectionRef: created.selection.id }]
  } as Study;
  const afterToggle = applyFacePick(topClick.selection, inspected.wallPick.faceId, pickIntentForModifiers({ ctrlKey: true }), lookup);
  requireCondition(afterToggle.outcome === "removed", `Ctrl-click on the selected wall gave ${afterToggle.outcome}, expected removed`);
  return {
    faceIds,
    namedSelection: {
      id: created.selection.id,
      faceIds: created.selection.geometryRefs.map((ref) => ref.entityId),
      faceFingerprints: parseFaceSetFingerprint(created.selection.fingerprint) ?? [],
      fingerprint: created.selection.fingerprint
    },
    tintedFaceIds: assignedFaceTintsForStudy(reused).map((tint) => tint.faceId).sort(),
    afterToggleOff: workingSelectionFaceIds(afterToggle.selection, lookup)
  };
}

function requireMultiPick(proof: MultiPickProof, wall: StepFaceRecord, top: StepFaceRecord, role: string): void {
  const expected = [wall.faceId, top.faceId];
  requireCondition(JSON.stringify(proof.faceIds) === JSON.stringify(expected), `${role} multi-pick selected ${proof.faceIds.join(", ")}, expected ${expected.join(", ")}`);
  requireCondition(JSON.stringify(proof.namedSelection.faceIds) === JSON.stringify(expected), `${role} named selection kept ${proof.namedSelection.faceIds.join(", ")}`);
  requireCondition(
    JSON.stringify(proof.namedSelection.faceFingerprints) === JSON.stringify([wall.fingerprint, top.fingerprint]),
    `${role} named selection changed a face fingerprint`
  );
  requireCondition(JSON.stringify(proof.tintedFaceIds) === JSON.stringify([...expected].sort()), `${role} reuse did not tint both faces`);
  requireCondition(JSON.stringify(proof.afterToggleOff) === JSON.stringify([top.faceId]), `${role} Ctrl-click did not remove the wall`);
}

/** Raycast like a viewer click and resolve the hit through the viewer's STEP pick seam. */
function raycastFace(
  object: THREE.Group,
  registry: StepFaceRegistry,
  origin: THREE.Vector3,
  direction: THREE.Vector3
): PickedFace {
  object.updateMatrixWorld(true);
  const [hit] = new THREE.Raycaster(origin, direction.normalize()).intersectObject(object, true);
  const faceId = hit && resolveStepPickFaceId(STEP_PICK_API, registry, { object: hit.object, faceIndex: hit.faceIndex }, { preferHoleWall: false, allowExactFallback: false });
  const record = registry.faces.find((face) => face.faceId === faceId);
  if (!record) throw new Error(`raycast from ${origin.toArray().join(",")} did not resolve a STEP face`);
  return { faceId: record.faceId, fingerprint: record.fingerprint };
}

function assignedCylinderStudy(wall: StepFaceRecord, top: StepFaceRecord): Study {
  return {
    id: "study-step-selection-proof",
    projectId: "project-step-selection-proof",
    name: "Cylinder selection proof",
    type: "static_stress",
    geometryScope: [{ bodyId: "body-uploaded", entityType: "body", entityId: "body-uploaded", label: "Cylinder" }],
    materialAssignments: [{
      id: "material-cylinder",
      materialId: "mat-aluminum-6061",
      selectionRef: "selection-cylinder-body",
      parameters: {},
      status: "complete"
    }],
    namedSelections: [
      {
        id: "selection-cylinder-body",
        name: "Cylinder",
        entityType: "body",
        geometryRefs: [{ bodyId: "body-uploaded", entityType: "body", entityId: "body-uploaded", label: "Cylinder" }],
        fingerprint: "body-uploaded-cylinder"
      },
      faceSelection(SUPPORT_SELECTION_ID, "Cylinder wall", wall),
      faceSelection(LOAD_SELECTION_ID, "Cylinder top", top)
    ],
    contacts: [],
    constraints: [{
      id: "constraint-cylinder-wall",
      type: "fixed",
      selectionRef: SUPPORT_SELECTION_ID,
      parameters: {},
      status: "complete"
    }],
    loads: [{
      id: "load-cylinder-top",
      type: "force",
      selectionRef: LOAD_SELECTION_ID,
      parameters: { value: 500, units: "N", direction: [0, 0, -1] },
      status: "complete"
    }],
    meshSettings: { preset: "medium", status: "not_started" },
    solverSettings: { analysisType: "linear_static", smallDisplacement: true },
    validation: [],
    runs: []
  };
}

function faceSelection(id: string, name: string, face: StepFaceRecord): Study["namedSelections"][number] {
  return {
    id,
    name,
    entityType: "face",
    geometryRefs: [{ bodyId: "body-uploaded", entityType: "face", entityId: face.faceId, label: face.faceId }],
    fingerprint: face.fingerprint
  };
}

function requireSelection(
  study: Study,
  selectionRef: string | undefined,
  role: string
): Study["namedSelections"][number] {
  const selection = study.namedSelections.find((candidate) => candidate.id === selectionRef);
  if (!selection) throw new Error(`${role} did not retain its named selection`);
  return selection;
}

function requireGeometryFaceId(selection: Study["namedSelections"][number], role: string): string {
  const faceId = selection.geometryRefs.find((reference) => reference.entityType === "face")?.entityId;
  if (!faceId) throw new Error(`${role} selection did not retain a face reference`);
  return faceId;
}

function requireMappedAssignment(
  picked: PickedFace,
  selection: Study["namedSelections"][number],
  role: string
): void {
  requireCondition(picked.faceId === requireGeometryFaceId(selection, role), `${role} changed face identity to ${picked.faceId}`);
  requireCondition(picked.fingerprint === selection.fingerprint, `${role} changed topology fingerprint`);
}

function previewTriangleCount(object: THREE.Object3D): number {
  let count = 0;
  object.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    const geometry = child.geometry as THREE.BufferGeometry;
    count += (geometry.getIndex()?.count ?? geometry.getAttribute("position")?.count ?? 0) / 3;
  });
  return count;
}

function previewEdgeSegmentCount(object: THREE.Object3D): number {
  let count = 0;
  object.traverse((child) => {
    if (!(child instanceof THREE.LineSegments)) return;
    const positions = (child.geometry as THREE.BufferGeometry).getAttribute("position");
    count += (positions?.count ?? 0) / 2;
  });
  return count;
}

function disposeObjectTree(object: THREE.Object3D): void {
  object.traverse((child) => {
    if (!(child instanceof THREE.Mesh || child instanceof THREE.LineSegments)) return;
    (child.geometry as THREE.BufferGeometry | undefined)?.dispose();
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    for (const material of materials) material?.dispose();
  });
}

function requireFace(face: StepFaceRecord | undefined, label: string): StepFaceRecord {
  if (!face) throw new Error(`${label} was not found`);
  return face;
}

function requireCondition(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function renderProofResult(result: StepSelectionProofResult): void {
  let proof = document.getElementById("openfea-step-selection-proof");
  if (!proof) {
    proof = document.createElement("pre");
    proof.id = "openfea-step-selection-proof";
    proof.setAttribute("role", "status");
    proof.style.cssText = [
      "position:fixed",
      "inset:16px",
      "z-index:2147483647",
      "overflow:auto",
      "margin:0",
      "padding:20px",
      "border:2px solid #38bdf8",
      "border-radius:12px",
      "background:#07111dee",
      "color:#e0f2fe",
      "font:13px/1.5 ui-monospace,monospace",
      "white-space:pre-wrap"
    ].join(";");
    document.body.appendChild(proof);
  }
  const summary = result.scales.map((scale) => (
    `${scale.diameterMm} mm · support ${scale.supportFaceId} · load ${scale.loadFaceId} · ` +
    `triangles ${scale.detailed.triangleCount} detailed / ${scale.balanced.triangleCount} playback · ` +
    `multi-pick ${scale.detailed.multiPick.faceIds.join(" + ")} (detailed) / ${scale.balanced.multiPick.faceIds.join(" + ")} (playback) · ` +
    `bottom ${scale.detailed.otherPicks.behindTop.faceId} behind the top, ${scale.detailed.otherPicks.notInSight.faceId} not in sight`
  ));
  proof.textContent = [
    `STEP selection LOD proof: ${result.ok ? "PASS" : "FAIL"}`,
    "",
    ...summary,
    ...(result.failures.length ? ["", ...result.failures] : [])
  ].join("\n");
}

declare global {
  interface Window {
    __openfeaStepSelectionProof?: {
      run: typeof runStepSelectionProof;
      lastResult?: StepSelectionProofResult;
    };
  }
}

window.__openfeaStepSelectionProof = { run: runStepSelectionProof };

if (new URLSearchParams(window.location.search).has("stepSelectionProof")) {
  void runStepSelectionProof().then((result) => {
    window.__openfeaStepSelectionProof!.lastResult = result;
    renderProofResult(result);
    document.title = `STEPSELECTION ${result.ok ? "OK" : "FAIL"} scales=${result.scales.length}`;
    console.log("[stepSelectionProof]", result);
  }).catch((error: unknown) => {
    const result: StepSelectionProofResult = {
      ok: false,
      reader: activeStepReader,
      scales: [],
      hole: null,
      failures: [error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error)]
    };
    window.__openfeaStepSelectionProof!.lastResult = result;
    renderProofResult(result);
    document.title = "STEPSELECTION FAIL";
    console.error("[stepSelectionProof]", result);
  });
}
