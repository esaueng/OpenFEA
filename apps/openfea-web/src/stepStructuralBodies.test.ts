import { payloadContactKey } from "@openfea/core-adapter";
import type { Study } from "@openfea/schema";
import type { OcctMesh } from "occt-import-js";
import { describe, expect, it } from "vitest";
import { buildStepFaceRegistry, stepAttributionForRegistry } from "./stepFaces";
import {
  planStepStructuralBodies,
  stepFuseMeshIndexGroups,
  stepMaterialBodyIdentities,
  stepOwnBodies,
  stepPayloadContacts,
  stepStructuralBodyWarning
} from "./stepStructuralBodies";

describe("STEP structural body planning", () => {
  it("meshes the supported tray and maps a selected rod payload to its nearest tray face", () => {
    const registry = buildStepFaceRegistry([
      oneFaceBody([[-2, -2, 0], [2, -2, 0], [0, 2, 0]], [0, 0, -1]),
      oneFaceBody([[-0.5, -0.5, 1], [0.5, -0.5, 1], [0, 0.5, 1]], [0, 0, 2]),
      oneFaceBody([[4.5, -0.5, 1], [5.5, -0.5, 1], [5, 0.5, 1]], [5, 0, 2])
    ]);
    const study = payloadStudy();

    const plan = planStepStructuralBodies(study, registry);

    expect(plan).toEqual({
      structuralMeshIndices: [0],
      structuralBodies: [{ min: [-2, -2, -1], max: [2, 2, 0] }],
      excludedBodyCount: 2,
      payloadContactFaceByLoadId: { "payload-rod-1": "step-face-0" }
    });
    expect(stepStructuralBodyWarning(plan!)).toContain("2 other bodies are only shown");
    const structuralAttribution = stepAttributionForRegistry(registry, plan!.structuralMeshIndices);
    expect(structuralAttribution.faceIds).toEqual(["step-face-0"]);
    expect(structuralAttribution.indices).toHaveLength(3);

    expect(stepPayloadContacts(study, plan!)).toEqual([
      { loadId: "payload-rod-1", payloadKey: payloadContactKey(study.loads[0]!), faceId: "step-face-0" }
    ]);
    // The study itself stays on the rod.
    expect(study.loads[0]?.selectionRef).toBe("selection-rod-top");
  });

  it("does not guess when selections identify multiple structural bodies", () => {
    const registry = buildStepFaceRegistry([
      oneFaceBody([[-2, -2, 0], [2, -2, 0], [0, 2, 0]], [0, 0, -1]),
      oneFaceBody([[-0.5, -0.5, 1], [0.5, -0.5, 1], [0, 0.5, 1]], [0, 0, 2]),
      oneFaceBody([[4.5, -0.5, 1], [5.5, -0.5, 1], [5, 0.5, 1]], [5, 0, 2])
    ]);
    const study = payloadStudy();
    study.loads.push({
      id: "force-on-third-body",
      type: "force",
      selectionRef: "selection-third",
      parameters: { value: 10, units: "N", direction: [0, 0, -1] },
      status: "ready"
    });
    study.namedSelections.push(faceSelection("selection-third", "step-face-2"));

    expect(planStepStructuralBodies(study, registry)).toBeNull();
  });

  it("counts every face of a load or support, not only its first", () => {
    // A second face on another body left that body out of the mesh, and the load without a place.
    const registry = buildStepFaceRegistry([
      oneFaceBody([[-2, -2, 0], [2, -2, 0], [0, 2, 0]], [0, 0, -1]),
      oneFaceBody([[-0.5, -0.5, 1], [0.5, -0.5, 1], [0, 0.5, 1]], [0, 0, 2]),
      oneFaceBody([[4.5, -0.5, 1], [5.5, -0.5, 1], [5, 0.5, 1]], [5, 0, 2])
    ]);
    const study = payloadStudy();
    study.namedSelections.push(faceSelection("selection-third", "step-face-2"));
    expect(planStepStructuralBodies(study, registry)?.structuralMeshIndices).toEqual([0]);
    study.constraints[0]!.selectionRefs = ["selection-third"];
    expect(planStepStructuralBodies(study, registry)).toBeNull();
  });

  it("resolves pairwise Boolean fuse selections to only their connected STEP bodies", () => {
    const registry = buildStepFaceRegistry([
      oneFaceBody([[0, 0, 0], [2, 0, 0], [0, 2, 0]], [0, 0, 1]),
      oneFaceBody([[2, 0, 0], [4, 0, 0], [2, 2, 0]], [4, 2, 1]),
      oneFaceBody([[10, 0, 0], [12, 0, 0], [10, 2, 0]], [12, 2, 1])
    ]);
    const study = payloadStudy();
    study.namedSelections = [
      faceSelection("fuse-source", "step-face-0"),
      faceSelection("fuse-target", "step-face-1")
    ];
    study.contacts = [{ id: "fuse-1", status: "ready", type: "fuse", source: "fuse-source", target: "fuse-target", kinematics: "small_sliding" }];

    expect(stepFuseMeshIndexGroups(study, registry)).toEqual([[0, 1]]);
    expect(stepOwnBodies(study, registry, null)).toEqual({ faceCounts: [1, 1, 1], share: [[0, 1]] });
    expect(planStepStructuralBodies(study, registry)).toBeNull();
  });

  it("names every STEP body for per-body materials and refuses to fuse bodies with different materials", () => {
    const registry = buildStepFaceRegistry([
      oneFaceBody([[0, 0, 0], [2, 0, 0], [0, 2, 0]], [0, 0, 1]),
      oneFaceBody([[2, 0, 0], [4, 0, 0], [2, 2, 0]], [4, 2, 1])
    ]);
    const study = payloadStudy();
    const assignment = { id: "default", materialId: "mat-steel", selectionRef: "body", parameters: {}, status: "complete" as const };
    study.materialAssignments = [assignment, { ...assignment, id: "b2", bodyId: "step-object-2", materialId: "mat-aluminum-6061" }];

    expect(stepMaterialBodyIdentities(study, registry)).toEqual([
      { name: "body:step-object-1", shape: { min: [0, 0, 0], max: [2, 2, 1] } },
      { name: "body:step-object-2", shape: { min: [2, 0, 0], max: [4, 2, 1] } }
    ]);

    study.namedSelections = [faceSelection("fuse-source", "step-face-0"), faceSelection("fuse-target", "step-face-1")];
    study.contacts = [{ id: "fuse-1", status: "ready", type: "fuse", source: "fuse-source", target: "fuse-target", kinematics: "small_sliding" }];
    expect(() => stepMaterialBodyIdentities(study, registry)).toThrow(/Body 1, Body 2 are fused into one solid/);
    study.materialAssignments = [assignment, { ...assignment, id: "b2", bodyId: "step-object-2" }];
    expect(stepMaterialBodyIdentities(study, registry)).toHaveLength(2);
  });

  it("tells our mesher which bodies are one piece", () => {
    const registry = buildStepFaceRegistry([0, 2, 4].map((x) => oneFaceBody([[x, 0, 0], [x + 2, 0, 0], [x, 2, 0]], [x, 0, 1])));
    const connected = (...pairs: Array<[type: "fuse" | "tie" | "contact", source: number, target: number]>): Study => ({
      ...payloadStudy(),
      loads: [],
      namedSelections: [0, 1, 2].map((face) => faceSelection(`on-${face}`, `step-face-${face}`)),
      contacts: pairs.map(([type, source, target], at) => ({ id: `connection-${at}`, status: "ready", type, source: `on-${source}`, target: `on-${target}`, kinematics: "small_sliding" }))
    });
    const share = (...pairs: Parameters<typeof connected>) => stepOwnBodies(connected(...pairs), registry, null)!.share;
    // Nothing is said, so all that touch are one.
    expect(stepOwnBodies(connected(), registry, null)).toEqual({ faceCounts: [1, 1, 1], share: true });
    // The solver joins the faces of these, and needs both.
    expect(share(["tie", 0, 1])).toBe(false);
    expect(share(["contact", 1, 2])).toBe(false);
    expect(share(["fuse", 0, 1])).toEqual([[0, 1]]);
    expect(share(["fuse", 0, 1], ["tie", 1, 2])).toEqual([[0, 1]]);
    expect(share(["contact", 0, 1], ["fuse", 2, 1])).toEqual([[2, 1]]);
    expect(share(["fuse", 0, 1], ["fuse", 1, 2])).toEqual([[0, 1, 2]]);

    // Bodies with the same number are of one material, which matters where they overlap.
    const of = (...ids: string[]): Study => ({ ...connected(), materialAssignments: ids.map((materialId, body) => ({ id: `material-${body}`, materialId, bodyId: `step-object-${body + 1}`, selectionRef: "", parameters: {}, status: "ready" })) });
    expect(stepOwnBodies(of("steel", "aluminum", "steel"), registry, null)!.materials).toEqual([0, 1, 0]);
    expect(stepOwnBodies(of("steel", "steel", "steel"), registry, null)).not.toHaveProperty("materials");

    const study = payloadStudy();
    expect(stepOwnBodies(study, registry, planStepStructuralBodies(study, registry))).toEqual({ faceCounts: [1, 1, 1], only: [0], share: false });
    const single = buildStepFaceRegistry([oneFaceBody([[0, 0, 0], [2, 0, 0], [0, 2, 0]], [0, 0, 1])]);
    expect(stepOwnBodies(study, single, null)).toBeUndefined();
  });

  it("groups long fuse chains without recursion depth limits", () => {
    // Contacts ordered high-to-low build a parent chain as deep as the body
    // count in the union-find; a recursive find overflows the stack on
    // crafted projects with thousands of bodies.
    const bodyCount = 10_000;
    const registry = buildStepFaceRegistry(
      Array.from({ length: bodyCount }, (_, index) =>
        oneFaceBody([[index * 10, 0, 0], [index * 10 + 1, 0, 0], [index * 10, 1, 0]], [index * 10, 0, 1]))
    );
    const study = payloadStudy();
    study.namedSelections = Array.from({ length: bodyCount }, (_, index) => faceSelection(`fuse-${index}`, `step-face-${index}`));
    study.contacts = [];
    for (let index = bodyCount - 1; index >= 1; index -= 1) {
      study.contacts.push({
        id: `fuse-contact-${index}`,
        status: "ready",
        type: "fuse",
        source: `fuse-${index}`,
        target: `fuse-${index - 1}`,
        kinematics: "small_sliding"
      });
    }

    const groups = stepFuseMeshIndexGroups(study, registry);

    expect(groups).toHaveLength(1);
    expect(groups[0]).toHaveLength(bodyCount);
  });
});

function payloadStudy(): Study {
  return {
    id: "study-payload",
    projectId: "project-payload",
    type: "dynamic_structural",
    materialAssignments: [],
    namedSelections: [
      faceSelection("selection-tray-support", "step-face-0"),
      faceSelection("selection-rod-top", "step-face-1")
    ],
    constraints: [{
      id: "support-1",
      type: "fixed",
      selectionRef: "selection-tray-support",
      parameters: {},
      status: "ready"
    }],
    loads: [{
      id: "payload-rod-1",
      type: "gravity",
      selectionRef: "selection-rod-top",
      parameters: {
        value: 5,
        units: "kg",
        direction: [0, 0, -1],
        payloadObject: {
          id: "step-object-2",
          label: "Rod 1",
          center: [0, 0, 1.5],
          volumeM3: 0.00064,
          volumeSource: "step",
          volumeStatus: "available"
        }
      },
      status: "ready"
    }]
  } as unknown as Study;
}

function faceSelection(id: string, faceId: string): Study["namedSelections"][number] {
  return {
    id,
    name: id,
    entityType: "face",
    geometryRefs: [{ bodyId: "body-uploaded", entityType: "face", entityId: faceId, label: faceId }],
    fingerprint: `test:${faceId}`
  };
}

function oneFaceBody(
  triangle: [[number, number, number], [number, number, number], [number, number, number]],
  boundsPoint: [number, number, number]
): OcctMesh {
  return {
    attributes: { position: { array: [...triangle.flat(), ...boundsPoint] } },
    index: { array: [0, 1, 2] },
    brep_faces: [{ first: 0, last: 0 }]
  } as unknown as OcctMesh;
}
