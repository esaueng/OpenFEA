import type { Project, Study } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import { resultSessionReducer } from "./resultSession";
import { meshInputsSignature, runInputsSignature, setupFingerprint, solvedInputsDigest, stiffnessSignature, withoutFileContents } from "./runInputs";
import { sampleProject } from "./testSupport";

const { project, displayModel, study } = await sampleProject();
const base = runInputsSignature(project, study, displayModel);
const signature = (nextStudy: Study, nextProject: Project = project) => runInputsSignature(nextProject, nextStudy, displayModel);
const patched = (patch: Partial<Study>) => ({ ...study, ...patch }) as Study;

describe("runInputsSignature", () => {
  test.each<[string, Partial<Study>]>([
    ["a load", { loads: [{ ...study.loads[0]!, parameters: { ...study.loads[0]!.parameters, value: 250 } }] }],
    ["a support", { constraints: [] }],
    ["the material", { materialAssignments: [{ ...study.materialAssignments[0]!, materialId: "mat-steel" }] }],
    ["the solver settings", { solverSettings: { ...study.solverSettings, smallDisplacement: false } } as Partial<Study>],
    ["the mesh", { meshSettings: { ...study.meshSettings, preset: "fine" } }],
    ["a typed element size", { meshSettings: { ...study.meshSettings, targetSizeMm: 4 } }],
    ["a face of a selection that carries a load", {
      namedSelections: study.namedSelections.map((selection) => (selection.id === study.loads[0]!.selectionRef
        ? { ...selection, geometryRefs: [{ ...selection.geometryRefs[0]!, entityId: "face-base-end" }] }
        : selection))
    }]
  ])("changes with %s", (_name, patch) => {
    expect(signature(patched(patch))).not.toBe(base);
  });

  test.each<[string, Partial<Study>]>([
    ["the study's name", { name: "Renamed" }],
    ["an entry's label", { loads: [{ ...study.loads[0]!, parameters: { ...study.loads[0]!.parameters, label: "L9" } }] }],
    ["the safety factor basis", { safetyFactorBasis: { strength: "ultimate" } } as Partial<Study>],
    ["the name of a load case", { loadCases: study.loadCases!.map((loadCase) => ({ ...loadCase, name: "Renamed" })) }],
    ["the goal", { goal: { safetyFactor: 3, maxDisplacementMm: 0.1 } } as Partial<Study>],
    ["an accepted point", { acceptedPoint: { point: "corner", reason: "Filleted", setupFingerprint: "1:a" } } as Partial<Study>],
    ["a selection nothing uses", { namedSelections: study.namedSelections.filter((selection) => selection.id !== "selection-face-rib-side") }],
    ["the key order of an entry", { loads: [JSON.parse(JSON.stringify(study.loads[0], Object.keys(study.loads[0]!).reverse().concat("value", "units", "direction")))] }]
  ])("does not change with %s, which never reaches the solver", (_name, patch) => {
    expect(signature(patched(patch))).toBe(base);
  });

  test("of a run's record reads how a direction was chosen, as the records of earlier versions do", () => {
    const [load] = study.loads;
    const chosen = patched({ loads: [{ ...load!, parameters: { ...load!.parameters, directionMode: "-Z" } }] } as Partial<Study>);
    expect(signature(chosen)).toBe(base);
    expect(solvedInputsDigest(project, chosen, displayModel)).not.toBe(solvedInputsDigest(project, study, displayModel));
  });

  test("changes with an assigned custom material's properties, not with another one's", () => {
    const material = (id: string, youngsModulus: number) => ({ id, name: id, youngsModulus }) as unknown as NonNullable<Project["customMaterials"]>[number];
    const assigned = patched({ materialAssignments: [{ ...study.materialAssignments[0]!, materialId: "custom-1" }] });
    const withMaterials = (...customMaterials: NonNullable<Project["customMaterials"]>) => signature({ ...assigned }, { ...project, customMaterials });
    const solved = withMaterials(material("custom-1", 70e9), material("custom-2", 1));
    expect(withMaterials(material("custom-1", 71e9), material("custom-2", 1))).not.toBe(solved);
    expect(withMaterials(material("custom-1", 70e9), material("custom-2", 2))).toBe(solved);
  });

  test("changes with the thermal study a temperature load reads, and with no other", () => {
    const thermal = (id: string, value: number) => ({ ...study, id, type: "steady_state_thermal", constraints: [{ ...study.constraints[0]!, type: "prescribed_temperature", parameters: { value } }], loads: [] }) as unknown as Study;
    const heated = patched({ loads: [{ ...study.loads[0]!, type: "temperature", parameters: { referenceTemperature: 20, sourceStudyId: "thermal-1" } }] });
    const withStudies = (...studies: Study[]) => signature({ ...heated }, { ...project, studies: [heated, ...studies] });
    const solved = withStudies(thermal("thermal-1", 80), thermal("thermal-2", 1));
    expect(withStudies(thermal("thermal-1", 90), thermal("thermal-2", 1))).not.toBe(solved);
    expect(withStudies(thermal("thermal-2", 1))).not.toBe(solved);
    expect(withStudies(thermal("thermal-1", 80), thermal("thermal-2", 2))).toBe(solved);
  });
});

describe("the mesh of a mesher", () => {
  const meshed = (source: string, nodes: number, change: object = {}) => patched({
    meshSettings: { ...study.meshSettings, meshRef: "project-1/mesh/wasm-gmsh-mesh.json", summary: { nodes, elements: 2 * nodes, warnings: [], source }, ...change }
  } as Partial<Study>);

  test("changes a result when another one is made at the same size, as its figures stand beside those of the result", () => {
    const solved = signature(meshed("wasm_openfea", 1_200));
    expect(signature(meshed("wasm_openfea", 1_200))).toBe(solved);
    expect(signature(meshed("wasm_gmsh", 1_000))).not.toBe(solved);
    expect(signature(meshed("wasm_openfea", 1_300))).not.toBe(solved);
    // Two meshers can come out at the same counts.
    expect(signature(meshed("wasm_gmsh", 1_200))).not.toBe(solved);
  });

  test("by Gmsh, in a project from before there was another mesher, opens with its results current", () => {
    const old = meshed("wasm_gmsh", 1_000);
    const session = { runId: "run-1", elapsedMs: 900, inputsSignature: "as an earlier version wrote it", outdatedBy: null };
    const opened = resultSessionReducer({}, { type: "referenced", studyId: old.id, session, currentSignature: signature(old) });
    const after = (now: Study) => resultSessionReducer(opened, { type: "inputsChanged", signatures: { [old.id]: signature(now) }, reason: "The part has a new mesh." })[old.id]?.outdatedBy;
    expect(after({ ...old })).toBeNull();
    // Once ours has made the mesh again, its figures are no longer those of the result.
    expect(after(meshed("wasm_openfea", 1_200))).toBe("The part has a new mesh.");
  });

  test("by Gmsh reads as it did before there was another mesher, so records of earlier runs still compare", () => {
    expect(solvedInputsDigest(project, meshed("wasm_gmsh", 1_000), displayModel)).toBe(solvedInputsDigest(project, meshed("core_solver", 1_000), displayModel));
  });

  test("changes a result with its size", () => {
    expect(signature(meshed("wasm_openfea", 1_200, { targetSizeMm: 4 }))).not.toBe(signature(meshed("wasm_gmsh", 1_000)));
    expect(signature(meshed("wasm_openfea", 1_200, { preset: "fine" }))).not.toBe(signature(meshed("wasm_gmsh", 1_000)));
  });

  test("still counts by its nodes where solutions are added up, in records of runs and next to an estimate", () => {
    expect(stiffnessSignature(project, meshed("wasm_openfea", 1_200), displayModel)).not.toBe(stiffnessSignature(project, meshed("wasm_gmsh", 1_000), displayModel));
    expect(solvedInputsDigest(project, meshed("wasm_openfea", 1_200), displayModel)).not.toBe(solvedInputsDigest(project, meshed("wasm_gmsh", 1_000), displayModel));
    expect(signature(meshed("preset_estimate", 1_200))).not.toBe(signature(meshed("preset_estimate", 1_000)));
  });
});

test("that the damping was measured never reaches the solver, its value does", async () => {
  const { project: shaken, study: harmonic, displayModel: shown } = await sampleProject("harmonic_response");
  const withSettings = (settings: object) => runInputsSignature(shaken, { ...harmonic, solverSettings: { ...harmonic.solverSettings, ...settings } } as Study, shown);
  expect(withSettings({ dampingMeasured: true })).toBe(withSettings({}));
  expect(withSettings({ dampingRatio: 0.03 })).not.toBe(withSettings({}));
});

describe("how a direction was chosen", () => {
  const withMode = (type: Study["loads"][number]["type"], directionMode: string | undefined) => patched({ loads: [{ ...study.loads[0]!, type, parameters: { ...study.loads[0]!.parameters, directionMode } }] } as Partial<Study>);

  test("leaves a result current unless it is the side a pressure acts on", () => {
    expect(signature(withMode("force", "-Z"))).toBe(signature(withMode("force", undefined)));
    expect(signature(withMode("pressure", "Normal"))).not.toBe(signature(withMode("pressure", "Opposite normal")));
  });

  test("still counts in the digest that project files hold", () => {
    const digest = (directionMode: string) => setupFingerprint(project, withMode("force", directionMode), displayModel);
    expect(digest("-Z")).not.toBe(digest("custom"));
  });
});

describe("meshInputsSignature", () => {
  const meshInputs = (nextStudy: Study) => meshInputsSignature(project, nextStudy, displayModel);
  const [first, second] = study.namedSelections.filter((selection) => selection.entityType === "face").map((selection) => selection.id);
  const contact = { id: "contact", type: "contact", source: first!, target: second!, formulation: "frictionless", kinematics: "small_sliding", status: "ready" } as const;
  const carried = (value: number, payloadId: string) => ({ ...study.loads[0]!, type: "gravity", parameters: { ...study.loads[0]!.parameters, value, payloadObject: { id: payloadId, label: "Motor" } } }) as Study["loads"][number];

  test("does not change with what only the solver reads", () => {
    const base = meshInputs(study);
    for (const patch of [
      { name: "Renamed" },
      { loads: [] },
      { constraints: [] },
      { materialAssignments: [{ ...study.materialAssignments[0]!, materialId: "mat-steel" }] },
      { solverSettings: { ...study.solverSettings, smallDisplacement: false } }
    ] as Array<Partial<Study>>) expect(meshInputs(patched(patch))).toBe(base);
    expect(meshInputs(patched({ contacts: [{ ...contact, frictionCoefficient: 0.2 }] }))).toBe(meshInputs(patched({ contacts: [contact] })));
  });

  test("changes with the element sizes, the connections and the bodies that stay out of the mesh", () => {
    const { id, source, target, kinematics, status } = contact;
    const signatures = [
      study,
      patched({ meshSettings: { ...study.meshSettings, preset: "fine" } }),
      patched({ meshSettings: { ...study.meshSettings, targetSizeMm: 4 } }),
      patched({ meshSettings: { ...study.meshSettings, localSizing: [{ id: "ls-1", faceId: "step-face-1", fingerprint: "", sizeMm: 1 }] } }),
      patched({ contacts: [contact] }),
      patched({ contacts: [{ id, type: "tie", source, target, kinematics, status }] }),
      patched({ loads: [carried(5, "step-object-1")] }),
      patched({ loads: [carried(5, "step-object-2")] })
    ].map(meshInputs);
    expect(new Set(signatures).size).toBe(signatures.length);
    expect(meshInputs(patched({ loads: [carried(9, "step-object-1")] }))).toBe(signatures[6]);
    // Every face of an entry counts, not only its first.
    const both = <Entry extends { selectionRefs?: string[] }>(entry: Entry) => ({ ...entry, selectionRefs: ["selection-web-face"] });
    expect(meshInputs(patched({ loads: [carried(5, "step-object-1")], constraints: study.constraints.map(both) }))).not.toBe(signatures[6]);
    expect(meshInputs(patched({ loads: [both(carried(5, "step-object-1"))] }))).not.toBe(signatures[6]);
  });

  test("does not change with a payload that leaves no body out of the mesh", () => {
    // Connected bodies are all meshed, and the parts that are no STEP file have one body.
    expect(meshInputs(patched({ contacts: [contact], loads: [carried(5, "step-object-1")] }))).toBe(meshInputs(patched({ contacts: [contact], loads: [] })));
    expect(meshInputs(patched({ loads: [carried(5, "payload-display-plate")] }))).toBe(meshInputs(patched({ loads: [] })));
  });
});

describe("without the contents of its files", () => {
  const source = (content: string) => ({ format: "step", filename: "part.step", contentBase64: content });
  const withFile = (content: string) => ({
    project: { ...project, geometryFiles: [{ ...project.geometryFiles[0]!, metadata: { embeddedModel: source(content), coreCloudGeometry: source(content) } }] } as Project,
    displayModel: { ...displayModel, nativeCad: source(content) } as unknown as typeof displayModel
  });

  test("a model keeps its signature and its fingerprint", () => {
    const { project: whole, displayModel: model } = withFile("c29saWQ=");
    const light = withoutFileContents(whole, model);
    expect(JSON.stringify(light)).not.toContain("c29saWQ=");
    const lightProject = { ...whole, geometryFiles: light.geometryFiles };
    expect(runInputsSignature(lightProject, study, light.displayModel)).toBe(runInputsSignature(whole, study, model));
    expect(setupFingerprint(lightProject, study, light.displayModel)).toBe(setupFingerprint(whole, study, model));
    expect(meshInputsSignature(lightProject, study)).toBe(meshInputsSignature(whole, study));
  });

  test("another file is still another model", () => {
    const [one, other] = ["c29saWQ=", "b3RoZXI="].map((content) => {
      const { project: whole, displayModel: model } = withFile(content);
      const light = withoutFileContents(whole, model);
      return setupFingerprint({ ...whole, geometryFiles: light.geometryFiles }, study, light.displayModel);
    });
    expect(one).not.toBe(other);
  });
});
