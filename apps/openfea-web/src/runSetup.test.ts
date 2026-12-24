import { describe, expect, test } from "vitest";
import type { Project, Study } from "@openfea/schema";
import { storedColumns, STUDY_TYPES } from "@openfea/study-core";
import { describeRunSetup, runSetupChanges } from "./runSetup";
import { createLocalStudy } from "./localProjectFactory";
import { sampleProject } from "./state/testSupport";

const { project, displayModel, study: sample } = await sampleProject();
const study: Study = { ...sample, loads: sample.loads.map((load) => ({ ...load, parameters: { ...load.parameters, value: 500, direction: [0, -1, 0] } })) } as Study;
const describeSetup = (nextStudy: Study, nextProject: Project = project, nextModel = displayModel) => describeRunSetup({ project: nextProject, study: nextStudy, displayModel: nextModel });
const base = describeSetup(study);
const changesTo = (patch: Partial<Study>, unitSystem: "SI" | "US" = "SI") => runSetupChanges(base, describeSetup({ ...study, ...patch } as Study), unitSystem);
const [load] = study.loads;
const [support] = study.constraints;

describe("what a run changed in the setup", () => {
  test("is nothing for the same setup, however the mesh was rebuilt and entries were relabelled", () => {
    expect(changesTo({
      name: "Renamed",
      loads: [{ ...load!, parameters: { ...load!.parameters, label: "Hook" } }],
      meshSettings: { ...study.meshSettings, meshRef: "another-mesh", summary: { nodes: 900, elements: 3000, warnings: [] } }
    })).toEqual([]);
  });

  test("names a load by its label, with only the part that changed", () => {
    const stronger = { loads: [{ ...load!, parameters: { ...load!.parameters, label: "L1", value: 800 } }] };
    expect(changesTo(stronger)).toEqual(["L1: Force 500 N → Force 800 N"]);
    expect(changesTo(stronger, "US")).toEqual(["L1: Force 112.4 lbf → Force 179.8 lbf"]);
    expect(changesTo({ loads: [{ ...load!, parameters: { ...load!.parameters, direction: [1, 0, 0] } }] })[0]).toBe("L1: into the face → +X");
  });

  test("leaves the area in mm² out of the name of a face beside inches", () => {
    const [selection] = study.namedSelections;
    const onFace = (name: string, entityId: string) => describeSetup({ ...study, constraints: [support!], namedSelections: [{ ...selection!, id: support!.selectionRef, name, geometryRefs: [{ ...selection!.geometryRefs[0]!, entityId }] }] } as Study);
    const change = (unitSystem: "SI" | "US") => runSetupChanges(onFace("+X planar face F7 (3,480 mm²)", "f7"), onFace("-X planar face F0 (4,800 mm²)", "f0"), unitSystem).join();
    expect(change("SI")).toContain("+X planar face F7 (3,480 mm²) → -X planar face F0 (4,800 mm²)");
    expect(change("US")).toContain("+X planar face F7 → -X planar face F0");
    expect(change("US")).not.toContain("mm²");
  });

  test("lists what was added and removed", () => {
    expect(changesTo({ loads: [] })).toEqual([expect.stringMatching(/^L1 removed \(Force 500 N, into the face, .+\)$/)]);
    expect(changesTo({ constraints: [support!, { ...support!, id: "second", parameters: { label: "FS 2" } }] })[0]).toMatch(/^FS 2 added \(.+\)$/);
  });

  test("names the material, the mesh and the solver settings", () => {
    expect(changesTo({ materialAssignments: [{ ...study.materialAssignments[0]!, materialId: "mat-steel" }] })).toEqual([expect.stringMatching(/^Material: Aluminum.* → .*Steel/)]);
    expect(changesTo({ meshSettings: { ...study.meshSettings, preset: "fine" } })).toEqual([`Mesh: ${study.meshSettings.preset} → fine`]);
    expect(changesTo({ meshSettings: { ...study.meshSettings, targetSizeMm: 2 } })).toEqual([`Mesh: ${study.meshSettings.preset} → element size 2 mm`]);
    expect(changesTo({ solverSettings: { ...study.solverSettings, yielding: true, loadSteps: 8 } } as Partial<Study>)).toEqual(["Yielding: off → on", "Load steps: automatic → 8"]);
  });

  test("lists load cases once the loads no longer act together", () => {
    const cases = [{ id: "case-default", name: "Default", enabled: true, loadIds: [load!.id] }, { id: "wind", name: "Wind", enabled: false, loadIds: [] }];
    expect(changesTo({ loadCases: cases } as Partial<Study>)).toEqual(['Load case "Default" added (L1)', 'Load case "Wind" added (no loads, not solved)']);
  });

  test("lists load cases with factors by their loads, never by how they are stored", () => {
    const loads = [load!, { ...load!, id: "second", parameters: { ...load!.parameters, label: "L2" } }];
    const factored = (factor: number) => describeSetup({ ...study, loads, ...storedColumns(loads, [{ id: "one", name: "One", enabled: true, factors: new Map([[load!.id, 1], ["second", factor]]) }, { id: "two", name: "Two", enabled: false, factors: new Map([[load!.id, 1]]) }]) } as Study);
    const { setup } = factored(1.5);
    expect(setup.filter(({ label }) => label.startsWith("Load case")).map(({ label, parts }) => [label, ...parts])).toEqual([['Load case "One"', "L1, 1.5 × L2", ""], ['Load case "Two"', "L1", "not solved"]]);
    expect(runSetupChanges(factored(1.5), factored(2), "SI")).toEqual(['Load case "One": L1, 1.5 × L2 → L1, 2 × L2']);
  });

  test("a load case that combines others changes with their loads only, also against an earlier record", () => {
    const loads = [load!, { ...load!, id: "second", parameters: { ...load!.parameters, label: "L2" } }];
    const combined = (name: string, side: string[], factor = 1.35) => describeSetup({ ...study, loads, loadCases: [{ id: "down", name, enabled: true, loadIds: [load!.id, "second"] }, { id: "side", name: "Side", enabled: true, loadIds: side }], loadCombinations: [{ id: "combo", name: "Combo", enabled: true, factors: [{ caseId: "down", factor }] }] } as unknown as Study);
    const now = combined("Down", []);
    expect(runSetupChanges(now, combined("Weight", []), "SI")).toEqual([]);
    // It named the load cases.
    const earlier = { ...now, setupDigest: "earlier", setup: now.setup.map((item) => (item.key === "case:combo" ? { ...item, key: "combination:combo", parts: ["1.35 × Down", ""], digest: "earlier" } : item)) };
    expect(runSetupChanges(earlier, now, "SI")).toEqual([]);
    expect(runSetupChanges(earlier, combined("Down", [], 1.5), "SI")).toEqual(['Load case "Combo": 1.35 × L1, 1.35 × L2 → 1.5 × L1, 1.5 × L2']);
  });

  test("shows a new model by its file and size", () => {
    const next = describeSetup(study, { ...project, geometryFiles: [{ ...project.geometryFiles[0]!, filename: "rib-2mm.step" }] }, { ...displayModel, dimensions: { ...displayModel.dimensions!, x: displayModel.dimensions!.x + 2 } });
    expect(runSetupChanges(base, next, "SI")).toEqual([expect.stringMatching(/^Part: .+, .+ mm × .+ mm × .+ mm → rib-2mm\.step, .+ mm × .+ mm × .+ mm$/)]);
  });

  test("says that something changed when the words cannot tell what", () => {
    const [selection] = study.namedSelections.filter((candidate) => candidate.id === load!.selectionRef);
    const moved = study.namedSelections.map((candidate) => (candidate === selection ? { ...candidate, geometryRefs: [{ ...candidate.geometryRefs[0]!, entityId: "face-base-end" }] } : candidate));
    expect(changesTo({ namedSelections: moved }).join()).toMatch(/L1/);
    expect(changesTo({ solverSettings: { ...study.solverSettings, smallDisplacement: false } } as Partial<Study>)).toEqual(["A setting that is not listed here changed"]);
  });

  test("a switch of the unit system is not a change", () => {
    expect(runSetupChanges(base, describeSetup(study, { ...project, unitSystem: "US" }), "US")).toEqual([]);
  });

  test("studies set up separately are matched by the names of their entries", () => {
    const other = describeSetup({
      ...study,
      id: "other",
      loads: [{ ...load!, id: "other-load", parameters: { ...load!.parameters, value: 800 } }],
      loadCases: [{ id: "case-default", name: "Default", enabled: true, loadIds: ["other-load"] }]
    } as Study);
    expect(runSetupChanges(base, other, "SI")).toEqual(["L1: Force 500 N → Force 800 N"]);
  });

  test.each(Object.keys(STUDY_TYPES).filter((type) => type !== "unsupported"))("every default setting of %s has words", (type) => {
    const created = createLocalStudy(type as never, project, displayModel) as Study;
    const { setup } = describeSetup({ ...created, materialAssignments: study.materialAssignments } as Study);
    const settings = setup.filter((item) => item.key.startsWith("setting:"));
    // Not choices the user makes: they have one value, or only route the solve.
    const fixed = ["analysisType", "smallDisplacement", "backend", "fidelity", "integrationMethod"];
    const shown = Object.keys(STUDY_TYPES[type as "static_stress"].defaultSettings()).filter((key) => !fixed.includes(key));
    expect(settings.map((item) => item.key)).toEqual(expect.arrayContaining(shown.map((key) => `setting:${key}`)));
    for (const item of settings) expect(item.parts.join("")).not.toBe("");
  });
});
