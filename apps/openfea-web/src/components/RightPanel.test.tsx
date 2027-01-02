import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { bracketDisplayModel } from "@openfea/samples";
import type { DisplayModel, Load, Project, ResultField, ResultProvenance, ResultSummary, SolveRecord, StructuralResultSummary, Study } from "@openfea/schema";
import { dynamicSettingConstraintMessage, editableNumberCommitValue, RightPanel, rangeProgressPercent } from "./RightPanel";
import type { EntryActions } from "../state/entryActions";
import type { StepId } from "../state/steps";
import { bucklingSummary, nonlinearSummary } from "../newAnalysisFixtures";
import { exportAtWork, resultExportItems } from "./panels/results/ResultExportMenu";
import { WorkspaceNoticeBanner } from "./panels/PanelChrome";
import type { WorkspaceNotice } from "../workspaceNotice";
import { answerFor } from "../state/answer";
import { studyAnswerOf } from "../state/testSupport";
import { StudySchema } from "@openfea/schema";
import { SUPPORTED_GEOMETRY_FORMAT_LABEL } from "../geometryFormats";
import type { StepGeometryMetadata } from "../lib/api";
import { createLocalSampleProject } from "../localProjectFactory";
import { rebaseSafetyFactorSummary, resolveSafetyFactorBasis } from "../safetyFactorBasis";
import type { MovementNote, SetupFindings } from "../setupFindings";

const rightPanelSource = [
  "RightPanel.tsx",
  "panels/ModelPanel.tsx",
  "panels/MaterialPanel.tsx",
  "panels/boundary/BoundaryPanel.tsx",
  "panels/boundary/AddEntry.tsx",
  "panels/boundary/EntryForm.tsx",
  "panels/boundary/EntryList.tsx",
  "panels/MeshPanel.tsx",
  "panels/RunPanel.tsx",
  "panels/ResultsPanels.tsx",
  "panels/results/ResultPanelParts.tsx",
  "panels/results/ResultExportMenu.tsx",
  "panels/PanelChrome.tsx",
  "panels/RightPanelProps.tsx"
].map((relative) => readFileSync(resolve(__dirname, relative), "utf8")).join("\n");

const project: Project = {
  id: "project-1",
  name: "Payload project",
  schemaVersion: "0.1.0",
  unitSystem: "SI",
  geometryFiles: [],
  studies: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z"
};

const displayModel: DisplayModel = {
  id: "display-uploaded",
  name: "Fixture imported body",
  bodyCount: 1,
  faces: [{ id: "face-top", label: "Top face", color: "#4da3ff", center: [0, 0, 0], normal: [0, 0, 1], stressValue: 0 }]
};

/** Named like the built-in bracket, whose shape the app can mesh without a file. */
const bracketModel: DisplayModel = { ...displayModel, name: "Bracket with a rib" };

const study: Study = {
  id: "study-1",
  projectId: "project-1",
  name: "Static Stress",
  type: "static_stress",
  geometryScope: [{ bodyId: "body-uploaded", entityType: "body", entityId: "body-uploaded", label: "Fixture body" }],
  materialAssignments: [],
  namedSelections: [{
    id: "selection-top",
    name: "Top face",
    entityType: "face",
    geometryRefs: [{ bodyId: "body-uploaded", entityType: "face", entityId: "face-top", label: "Top face" }],
    fingerprint: "face-top"
  }],
  contacts: [],
  constraints: [],
  loads: [],
  meshSettings: { preset: "medium", status: "not_started" },
  solverSettings: {},
  validation: [],
  runs: []
};

const resultSummary: ResultSummary = {
  maxStress: 0,
  maxStressUnits: "MPa",
  maxDisplacement: 0,
  maxDisplacementUnits: "mm",
  safetyFactor: 0,
  reactionForce: 0,
  reactionForceUnits: "N"
};

const computedProvenance: ResultProvenance = { kind: "opencae_core_fea", solver: "opencae-core-sparse-tet", runnerVersion: "browser-0.2.0", meshSource: "actual_volume_mesh", resultSource: "computed", units: "mm-N-s-MPa" };

/** A solve that tells apart where the stress is, in MPa, of a part that yields at 276 MPa. */
function solvedSummary({ corner, rest }: { corner?: number; rest: number }): StructuralResultSummary {
  const maxStress = Math.max(corner ?? 0, rest);
  const at = (stress: number) => ({ stress, safetyFactor: 276 / stress, pointMm: [0, 0, 0] as [number, number, number] });
  const solveRecord: SolveRecord = {
    version: 1,
    mesh: { elementType: "Tet10", nodes: 4941, elements: 2880, totalDofs: 14823, freeDofs: 14748, flaggedElements: 0 },
    equations: { residual: 1.17e-10, residualKind: "relative_residual", equilibriumError: 9e-12 },
    stress: { elementPeak: maxStress, nodalAverageAtPeak: 0.9 * maxStress, regions: { ...(corner ? { corner: { ...at(corner), bandMm: 5 } } : {}), rest: at(rest) } }
  };
  return { maxStress, maxStressUnits: "MPa", maxDisplacement: 0.1, maxDisplacementUnits: "mm", safetyFactor: 276 / maxStress, reactionForce: 500, reactionForceUnits: "N", loadSummary: { appliedLoadMagnitude: 500 }, provenance: computedProvenance, solveRecord };
}

function renderPanel(activeStep: StepId, overrides: Partial<Parameters<typeof RightPanel>[0]> = {}) {
  const shown = { project, study, displayModel, resultSummary, ...overrides };
  return renderToStaticMarkup(
    <RightPanel
      activeStep={activeStep}
      answer={shown.resultSummary && studyAnswerOf({ ...shown, result: { summary: shown.resultSummary, runId: "run", fields: [], variants: [], variantRefs: [], activeVariantId: "", outdatedBy: shown.resultsOutdated ? "Load updated." : null } })}
      project={project}
      displayModel={displayModel}
      study={study}
      selectedFace={null}
      meshShown={false}
      resultSummary={resultSummary}
      runProgress={0}
      sampleModel="bracket"
      sampleAnalysisType="static_stress"
      openEntry={null}
      onOpenEntry={vi.fn()}
      entries={{} as EntryActions}
      nextType={null}
      entryCursor={null}
      finerMeshAsked={false}
      onFinerMeshMade={vi.fn()}
      onEntryCursorTaken={vi.fn()}
      pickedFaces={[]}
      pickedNameId={null}
      onPickFace={vi.fn()}
      onPickNamedSelection={vi.fn()}
      onRenameNamedSelection={vi.fn(() => null)}
      onDeleteNamedSelection={vi.fn()}
      onResetModelOrientation={vi.fn()}
      onLoadSample={vi.fn()}
      onUploadModel={vi.fn()}
      onSampleModelChange={vi.fn()}
      onSampleAnalysisTypeChange={vi.fn()}
      onShowMesh={vi.fn()}
      onAssignMaterial={vi.fn()}
      onGenerateMesh={vi.fn()}
      onCancelMesh={vi.fn()}
      onStepSelect={vi.fn()}
      {...overrides}
    />
  );
}

test.each(["static_stress", "dynamic_structural", "steady_state_thermal"] as const)("offers the loads of a %s study under a name of their own", (type) => {
  const html = renderPanel("loads", { study: StudySchema.parse({ ...study, type }) });
  const add = html.match(/<section class="add-entry" aria-label="Add a [\s\S]*?<\/section>/)?.[0];

  expect(add).toBeDefined();
  expect(add).toContain(type === "steady_state_thermal" ? ">Heat flux<" : ">Force<");
});

function uploadedStepProject(status: StepGeometryMetadata["status"], message?: string): Project {
  return {
    ...project,
    geometryFiles: [{
      id: "geom-upload",
      projectId: project.id,
      filename: "fixture.step",
      localPath: "uploads/fixture.step",
      artifactKey: "project-1/geometry/uploaded-display.json",
      status: "ready",
      metadata: {
        source: "local-upload",
        stepGeometry: { status, message }
      }
    }]
  };
}

test("lists a solve that converged only in part under what can be trusted", () => {
  const message = "Static sparse CG partially converged.";
  const html = renderPanel("results", { resultSummary: {
    ...resultSummary,
    diagnostics: [{ id: "partial-convergence", severity: "warning", source: "solver", message, suggestedActions: [] }]
  } });
  expect(html).toMatch(new RegExp(`Solution found.*Only partly.*${message}`));
});

describe("RightPanel advanced loads", () => {
  const advancedStudy: Study = {
    ...study,
    namedSelections: [
      ...study.namedSelections,
      {
        id: "selection-bottom",
        name: "Bottom face",
        entityType: "face",
        geometryRefs: [{ bodyId: "body-uploaded", entityType: "face", entityId: "face-bottom", label: "Bottom face" }],
        fingerprint: "face-bottom"
      },
      {
        id: "selection-body",
        name: "Fixture body",
        entityType: "body",
        geometryRefs: [{ bodyId: "body-uploaded", entityType: "body", entityId: "body-uploaded", label: "Fixture body" }],
        fingerprint: "body-uploaded"
      }
    ]
  };

  const twoFaces: DisplayModel = { ...displayModel, faces: [...displayModel.faces, { ...displayModel.faces[0]!, id: "face-bottom", label: "Bottom face", normal: [0, 0, -1] }] };
  const formOf = (load: Load) => renderPanel("loads", { displayModel: twoFaces, study: { ...advancedStudy, loads: [load] } as Study, openEntry: { kind: "load", id: load.id } });

  test("shows an explicit remote point and distributed-wrench disclaimer", () => {
    const html = formOf({ id: "load-1", type: "remote_force", selectionRef: "selection-top", parameters: { units: "N", direction: [0, 0, -1], remotePoint: [1, 2, 3] }, status: "complete" });

    expect(html).toContain("Point where the force acts");
    expect(html).toContain("Nothing rigid connects the point of the force to the face.");
    const offered = renderPanel("loads", { study: advancedStudy });
    expect(offered).toContain("Surface traction");
    expect(offered).toContain("Body force");
  });

  test("shows the opposing face and bonded-linear warning for preload", () => {
    const html = formOf({ id: "load-1", type: "bolt_preload", selectionRef: "selection-top", parameters: { units: "N", secondarySelectionRef: "selection-bottom" }, status: "complete" });

    expect(html).toContain("Opposing face");
    expect(html).toContain("Bottom face");
    expect(html).toContain("An approximation: it only pulls the two faces together.");
  });
});
describe("RightPanel result probes", () => {
  test("leads to the table of a load over time, which has the pinned points at every moment", () => {
    const pin = { id: "probe-1", anchor: { kind: "sample" as const, point: [1, 2, 3] as [number, number, number] }, point: [1, 2, 3] as [number, number, number], value: 4, units: "MPa" };
    const moving = { ...resultSummary, transient: { analysisType: "dynamic_structural" as const, integrationMethod: "newmark_average_acceleration" as const, startTime: 0, endTime: 0.1, timeStep: 0.005, outputInterval: 0.005, dampingRatio: 0.02, frameCount: 21, peakDisplacementTimeSeconds: 0.045, peakDisplacement: 4.25 } };
    const html = renderPanel("results", { resultSummary: moving, resultProbes: [pin, { ...pin, id: "probe-2" }], onOpenSheet: vi.fn() });
    expect(html).toContain("Show the 2 pinned points over time");
    // They stand in one place, not in both.
    expect(html).not.toContain("Pinned points");
    expect(renderPanel("results", { resultSummary: moving, onOpenSheet: vi.fn() })).not.toContain("over time</button>");
  });

  test("lists raw engineering readings with removal, clear, and cap feedback", () => {
    const html = renderPanel("results", {
      resultProbes: [{
        id: "probe-1",
        anchor: { kind: "sample", point: [1, 2, 3] },
        point: [1, 2, 3],
        value: 0.000456789,
        units: "MPa",
        governingVariantName: "Service"
      }],
      resultProbeLimitReached: true,
      onRemoveResultProbe: vi.fn(),
      onClearResultProbes: vi.fn()
    });

    expect(html).toContain("Pinned points");
    expect(html).toContain("0.0004568 MPa");
    expect(html).toContain("Highest here in Service");
    expect(html).toContain("Clear all");
    expect(html).toContain('aria-label="Remove point 1"');
    expect(html).toContain("No more points can be pinned. Remove one to pin another.");
  });
});

describe("RightPanel view tools", () => {
  test("leaves fit, section, mesh and dimensions to the bar over the part", () => {
    const html = renderPanel("model", {});
    expect(html).not.toContain("view-tool-grid");
    expect(html).not.toContain("Open section");
    expect(html).not.toContain("Section plane axis");
    // So does looking along an axis. Only a part that was saved turned can be turned back.
    expect(html).not.toContain("Axis view");
    expect(html).not.toContain("Turn the part back");
    const rotatedHtml = renderPanel("model", { displayModel: { ...displayModel, orientation: { x: 0, y: 0, z: 90 } } });
    expect(rotatedHtml).toMatch(/<button class="secondary wide" type="button">.*?Turn the part back<\/button><p class="field-note">It was saved turned by X 0°, Y 0°, Z 90°\.<\/p>/);
    // The size always reads in the panel, whatever the viewer shows.
    const measured = { ...displayModel, dimensions: { x: 120, y: 34, z: 88, units: "mm" } };
    expect(renderPanel("model", { displayModel: measured })).toContain("120 × 34 × 88 mm");
  });
});

describe("RightPanel run variants and load cases", () => {
  test("names the cases of a load and leads to their table", () => {
    const caseStudy: Study = {
      ...study,
      loads: [{ id: "load-1", type: "force", selectionRef: "selection-top", parameters: { value: 100, units: "N", direction: [0, 0, -1] }, status: "complete" }],
      loadCases: [
        { id: "case-service", name: "Service", enabled: true, loadIds: ["load-1"] },
        { id: "case-reverse", name: "Reverse", enabled: true, loadIds: [] }
      ],
      loadCombinations: [{
        id: "combination-net",
        name: "Net signed",
        enabled: true,
        factors: [{ caseId: "case-service", factor: 1 }, { caseId: "case-reverse", factor: -1 }]
      }]
    };

    const html = renderPanel("loads", { study: caseStudy, newLoadCase: "Service" });

    expect(html).toContain("3 load cases. New loads go into Service.");
    expect(html).toContain("Open the table");
    expect(html).toContain("Top face · into the face (along global -Z) · Service, Net signed");
  });
});
describe("RightPanel payload mass controls", () => {
  const force: Load = { id: "load-1", type: "force", selectionRef: "selection-top", parameters: { value: 500, units: "N", direction: [0, 0, -1], directionMode: "-Z" }, status: "complete" };
  const formOf = (load: Load) => renderPanel("loads", { study: { ...study, loads: [load] } as Study, openEntry: { kind: "load", id: load.id } });

  test("offers into-face, out-of-face, axis and typed directions over the unchanged stored values", () => {
    const axis = formOf(force);
    const pressed = (html: string) => [...html.match(/aria-label="Direction">[\s\S]*?<\/div>(?=<label|<fieldset|<p|<div class="panel|$)/)![0].matchAll(/aria-pressed="true"(?: aria-label="([^"]+)")?[^>]*>(?:<svg.*?<\/svg>)?([^<]*)/g)].map(([, label, text]) => label ?? text);
    for (const name of ["Global -Y", "Global +X"]) expect(axis).toContain(`aria-pressed="false" aria-label="${name}"`);
    expect(axis).toMatch(/<\/svg>Into face<\/button>.*?<\/svg>Out of face<\/button>/);
    expect(axis).toContain(">Other: X, Y and Z</button>");
    expect(pressed(axis)).toEqual(["Global -Z"]);
    expect(pressed(formOf({ ...force, parameters: { ...force.parameters, directionMode: "Opposite normal" } }))).toEqual(["Into face"]);
    expect(pressed(formOf({ ...force, parameters: { ...force.parameters, direction: [0, 0, 1], directionMode: "Normal" } }))).toEqual(["Out of face"]);
  });

  test("leads a form with its name and one sentence on what the type does", () => {
    const html = formOf(force);
    expect(html).toContain('<h2 tabindex="-1"><span class="load-mark">L1</span> Force</h2>');
    expect(html).toContain("A total force, spread evenly over the face.");
    expect(html.indexOf("A total force spread")).toBeLessThan(html.indexOf(">Force<span"));
    expect(formOf({ ...force, type: "pressure" })).toContain("Force per area on the face");
    expect(renderPanel("supports", { study: { ...study, constraints: [{ id: "fs-1", type: "fixed", selectionRef: "selection-top", parameters: {}, status: "complete" }] }, openEntry: { kind: "support", id: "fs-1" } })).toContain("Holds the face still in the chosen directions");
  });

  test("lists what is already there before what can be added", () => {
    const populated: Study = {
      ...study,
      constraints: [{ id: "fs-1", type: "fixed", selectionRef: "selection-top", parameters: {}, status: "complete" }],
      loads: [{ id: "load-1", type: "force", selectionRef: "selection-top", parameters: { value: 500, units: "N", direction: [0, 0, -1] }, status: "complete" }]
    };
    const supports = renderPanel("supports", { study: populated });
    expect(supports.indexOf(">1 support</h3>")).toBeGreaterThan(-1);
    expect(supports.indexOf(">1 support</h3>")).toBeLessThan(supports.indexOf("Add a support"));
    const loads = renderPanel("loads", { study: populated });
    expect(loads.indexOf(">1 load</h3>")).toBeGreaterThan(-1);
    expect(loads.indexOf(">1 load</h3>")).toBeLessThan(loads.indexOf("Add a load"));
  });

  test("maps range slider values to a full visual fill at the maximum", () => {
    expect(rangeProgressPercent(1, 1, 4)).toBe(0);
    expect(rangeProgressPercent(2.5, 1, 4)).toBe(50);
    expect(rangeProgressPercent(4, 1, 4)).toBe(100);
    expect(rangeProgressPercent(5, 1, 4)).toBe(100);
  });

  test("shows result provenance labels in result metadata", () => {
    const coreHtml = renderPanel("results", {
      resultSummary: {
        ...resultSummary,
        provenance: { kind: "opencae_core_fea", solver: "opencae-core-cloud", solverVersion: "0.1.0", meshSource: "actual_volume_mesh", resultSource: "computed", units: "mm-N-s-MPa" }
      }
    });

    expect(coreHtml).toContain("OpenCAE Core Cloud");
    expect(coreHtml).not.toContain("Core solver version");
    expect(coreHtml).not.toContain("Core model schema version");
    expect(coreHtml).toContain("Mesh source");
    expect(coreHtml).toContain("Mesh of the part");
    expect(coreHtml).toContain("Solver method");
    expect(coreHtml).toContain("<strong>Linear static</strong>");
    expect(coreHtml).not.toContain("sparse_static");
    expect(coreHtml).not.toContain("Local fallback");
  });

  test("uses the concise local result label", () => {
    const html = renderPanel("results", {
      resultSummary: {
        ...resultSummary,
        provenance: {
          kind: "opencae_core_fea",
          solver: "opencae-core-sparse-tet",
          runnerVersion: "browser-0.2.0",
          meshSource: "actual_volume_mesh",
          resultSource: "computed",
          units: "mm-N-s-MPa"
        }
      }
    });

    expect(html).toContain("Solved in this browser");
    expect(html).not.toContain("OpenFEA Core Local (in-browser)");
  });

  test.each([["today", { runnerVersion: "browser-0.1.0" }], ["before heat results named their versions", {}]])("names the browser as the source of a heat result saved %s", (_when, versions) => {
    const html = renderPanel("results", {
      study: { ...study, type: "steady_state_thermal" },
      resultSummary: {
        analysisType: "steady_state_thermal", minTemperature: 20, maxTemperature: 25, temperatureUnits: "°C", maxHeatFlux: 1, heatFluxUnits: "W/m^2",
        appliedHeat: 1, generatedHeat: 0, reactionHeat: -1, heatRateUnits: "W", energyBalanceRelativeError: 0,
        provenance: { kind: "opencae_core_fea", solver: "opencae-core-steady-thermal", meshSource: "actual_volume_mesh", resultSource: "computed", units: "m-N-s-Pa", ...versions }
      } as ResultSummary
    });
    expect(html).toContain("Solved in this browser");
    expect(html).toMatch(/data-check="source".*?<strong>Computed FEA<\/strong>/);
  });

  test("says how far the applied load may go until it just meets the goal", () => {
    const html = renderPanel("results", { resultSummary: solvedSummary({ rest: 276 / 1.8 }) });

    // 1.8 of the 2 that are asked.
    expect(html).toMatch(/Load multiplier to the goal<\/span><strong>0\.9×, 450\sN<\/strong>/);
    expect(html).toContain("scaled from this result, so confirm it with a run");
  });

  test("renders a missing-unit diagnostic instead of undefined result units", () => {
    const html = renderPanel("results", {
      resultSummary: {
        ...resultSummary,
        maxStress: 39,
        maxStressUnits: undefined,
        maxDisplacement: 0.5,
        maxDisplacementUnits: undefined,
        reactionForce: 500,
        reactionForceUnits: undefined
      } as unknown as ResultSummary,
      resultFields: [{
        id: "field-stress",
        runId: "run-missing-units",
        type: "stress",
        location: "element",
        values: [39],
        min: 39,
        max: 39,
        units: undefined
      } as unknown as ResultField]
    });

    expect(html).toContain("Unit missing");
    expect(html).not.toContain("undefined");
    expect(html).not.toContain("Max total load");
  });

  test("shows legacy cloud results as read-only historical provenance", () => {
    const html = renderPanel("results", {
      resultSummary: {
        ...resultSummary,
        provenance: { kind: "opencae_core_fea", solver: ["cloudflare-fea", "calculix"].join("-"), solverVersion: "0.1.0", meshSource: "actual_volume_mesh", resultSource: "computed", units: "mm-N-s-MPa" }
      }
    });

    expect(html).toContain("Legacy backend result");
    expect(html).toContain("This is an old result, which can only be looked at. Run the study again to get a current one.");
  });

  test("says why a preview is not bent, and blocks reverse-check capacity for complex geometry", () => {
    const html = renderPanel("results", {
      displayModel: bracketDisplayModel,
      study: {
        ...study,
        loads: [{ id: "load-1", type: "force", selectionRef: "selection-top", parameters: { value: 500, units: "N", direction: [0, -1, 0] }, status: "complete" }]
      },
      resultSummary: {
        ...resultSummary,
        reactionForce: 0,
        provenance: { kind: "local_estimate", solver: "opencae-core-preview-sdof", solverVersion: "0.1.0", meshSource: "structured_block_proxy", resultSource: "computed_preview", units: "mm-N-s-MPa" }
      },
      resultFields: [{
        id: "field-displacement",
        runId: "run-preview",
        type: "displacement",
        location: "node",
        values: [0, 0.1],
        min: 0,
        max: 0.1,
        units: "mm",
        provenance: { kind: "local_estimate", solver: "opencae-core-preview-sdof", solverVersion: "0.1.0", meshSource: "structured_block_proxy", resultSource: "computed_preview", units: "mm-N-s-MPa" }
      }]
    });

    expect(html).toContain("OpenFEA Core Preview");
    expect(html).toContain("This rough preview was not solved on the real shape of the part, so its bent shape is not shown.");
    expect(html).toContain("The force at the supports is not known for this result.");
    expect(html).not.toContain("Max total load");
  });

  test("reports the completed solve time once it is no longer an estimate", () => {
    const finished = renderPanel("run", { runProgress: 0, solveElapsedMs: 4200 });

    expect(finished).toContain("<span>Last solved in</span><strong>4s</strong>");
    // A run in flight has not solved anything yet; the previous time would read as its own.
    expect(renderPanel("run", { runProgress: 42, solveElapsedMs: 4200 })).not.toContain("solved in");
    expect(renderPanel("run", { runProgress: 0 })).not.toContain("solved in");
  });

  test("does not show an assigned material before one is applied", () => {
    const html = renderPanel("material", { study: { ...study, materialAssignments: [] } });

    // The row states the gap and is the way to close it; the process follows from the material.
    expect(html).toContain("No material yet");
    expect(html).not.toContain('role="radiogroup"');
    expect(html).not.toContain("bracket · all bodies");
  });

  test("lists bodies with a material picker each only when the model has more than one body", () => {
    const bodies = [1, 2].map((index) => ({ id: `step-object-${index}`, label: `Body ${index}`, meshIndex: index - 1, faceIds: new Set<string>() }));
    const perBody = {
      ...study,
      materialAssignments: [
        { id: "default", materialId: "mat-steel", selectionRef: "selection-body", parameters: {}, status: "complete" as const },
        { id: "b2", materialId: "mat-aluminum-6061", selectionRef: "selection-body", bodyId: "step-object-2", parameters: {}, status: "complete" as const }
      ]
    };
    const html = renderPanel("material", { study: perBody, modelBodies: bodies });
    expect(html).toContain('aria-label="Body materials"');
    expect(html).toContain('aria-label="Material for Body 1"');
    expect(html).toContain('aria-label="Material for Body 2"');
    expect(html).toMatch(/Body 1<\/strong><small>Steel<\/small>.*?>As the part<\/option>/);
    expect(html).toContain("Body 1 material");
    expect(html).toContain("Use Steel for all bodies");

    // One body (or none known) keeps the single-material panel unchanged.
    for (const modelBodies of [[], bodies.slice(0, 1)]) {
      const single = renderPanel("material", { modelBodies });
      expect(single).toBe(renderPanel("material"));
      expect(single).not.toContain("Body materials");
    }
  });

  test("leaves starting, stopping and progress to the answer strip", () => {
    for (const runProgress of [0, 42]) {
      const markup = renderPanel("run", { runProgress, canCancelSimulation: runProgress > 0 });
      expect(markup).not.toMatch(/<button[^>]*>[^<]*(Run|Stop) simulation/);
      expect(markup).not.toContain("progressbar");
      expect(markup).not.toContain("Time remaining");
    }
  });

  test("skips loads for modal readiness and shows mode-count settings", () => {
    const modalStudy: Study = { ...study, name: "Modal Analysis", type: "modal_analysis", solverSettings: { modeCount: 6 } };
    const markup = renderPanel("run", { study: modalStudy });
    expect(markup).toContain("Number of shapes");
    expect(markup).toMatch(/role="spinbutton"[^>]*aria-valuemin="1" aria-valuemax="30"[^>]*value="6"/);
    expect(markup).not.toContain("Load added");
    expect(markup).toContain("<span>Method</span><strong>Lowest frequencies (shift-invert)</strong>");
  });

  test("renders the figures of a vibration run and leaves shapes and swing to the view", () => {
    const modalStudy: Study = { ...study, name: "Modal Analysis", type: "modal_analysis", solverSettings: { modeCount: 2 } };
    const modalSummary: ResultSummary = {
      analysisType: "modal_analysis",
      requestedModeCount: 2,
      convergedModeCount: 2,
      modes: [
        { modeIndex: 1, frequencyHz: 81.5, eigenvalue: 262_188, scaledResidual: 1e-8, fieldId: "mode-1" },
        { modeIndex: 2, frequencyHz: 220, eigenvalue: 1_910_751, scaledResidual: 2e-8, fieldId: "mode-2" }
      ]
    };
    const modalFields: ResultField[] = [0, 1].map((frameIndex) => ({
      id: `mode-1-phase-${frameIndex}`,
      runId: "run-modal",
      type: "mode_shape",
      location: "node",
      values: [1],
      vectors: [[1, 0, 0]],
      min: 0,
      max: 1,
      units: "normalized",
      modeIndex: 1,
      frequencyHz: 81.5,
      eigenvalue: 262_188,
      scaledResidual: 1e-8,
      frameIndex,
      timeSeconds: frameIndex / 2
    }));
    const markup = renderPanel("results", { study: modalStudy, resultSummary: modalSummary, resultFields: modalFields, selectedModeIndex: 1, onExportResultData: vi.fn() });
    expect(markup).toContain("Shape 1");
    // The strip and the table under the part have the frequencies.
    expect(markup).not.toContain("81.5 Hz");
    expect(markup).toMatch(/Eigenvalue<\/span><strong>2\.622e\+5/);
    expect(markup).not.toContain("aria-pressed");
    expect(markup).not.toContain('type="range"');
    expect(markup).toContain("Lowest frequencies (shift-invert)");
    // The menu renders only while it is open, so its items are checked where they are made.
    expect(markup).toContain('aria-label="Export" aria-haspopup="menu"');
    expect(resultExportItems({ onExportResultData: vi.fn() }, "mode").map(({ label, detail }) => [label, detail])).toEqual([["Table of values (CSV)", "Of the shape on the part"], ["ParaView (VTU)", "Of the shape on the part"]]);
    expect(markup).not.toContain("Effective mass");
  });

  test("judges the mass that the shapes move, whose table is in the sheet", () => {
    const modalStudy: Study = { ...study, name: "Modal Analysis", type: "modal_analysis", solverSettings: { modeCount: 2 } };
    const modalSummary: ResultSummary = {
      analysisType: "modal_analysis",
      requestedModeCount: 2,
      convergedModeCount: 2,
      provenance: { kind: "opencae_core_fea", solver: "opencae-core-modal", solverVersion: "0.1.4", meshSource: "actual_volume_mesh", resultSource: "computed", units: "mm-N-s-MPa" },
      modes: [
        { modeIndex: 1, frequencyHz: 59.66, eigenvalue: 140_520, scaledResidual: 3e-7, fieldId: "mode-1" },
        { modeIndex: 2, frequencyHz: 96.76, eigenvalue: 369_610, scaledResidual: 4e-7, fieldId: "mode-2" }
      ],
      massParticipation: {
        massUnits: "t",
        massMatrix: "lumped",
        totalMass: 0.0108,
        unconstrainedMass: [0.01058, 0.01058, 0.01058],
        computedOnProjectedModel: true,
        modes: [
          { modeIndex: 1, participationFactor: [0, 0, 0.0812], effectiveMass: [0, 0, 0.006588], effectiveMassRatio: [0, 0, 0.61], cumulativeEffectiveMassRatio: [0, 0, 0.61] },
          { modeIndex: 2, participationFactor: [0, 0.0811, 0], effectiveMass: [0, 0.006577, 0], effectiveMassRatio: [0, 0.609, 0], cumulativeEffectiveMassRatio: [0, 0.609, 0.61] }
        ]
      }
    };
    const markup = renderPanel("results", { study: modalStudy, resultSummary: modalSummary, resultFields: [], selectedModeIndex: 1 });
    expect(markup).toContain("Mass the shapes move");
    expect(markup).toContain("A later frequency response along X, Y and Z needs more shapes.");
    expect(markup).toMatch(/Mass of the part<\/span><strong>10\.8 kg/);
    expect(markup).not.toContain("<table");
  });

  test("renders thermal results as the final workflow step with readable metrics", () => {
    const thermalStudy: Study = { ...study, name: "Steady Thermal", type: "steady_state_thermal" };
    const html = renderPanel("results", {
      study: thermalStudy,
      resultSummary: {
        analysisType: "steady_state_thermal",
        minTemperature: 20,
        maxTemperature: 24.830578943767595,
        temperatureUnits: "°C",
        maxHeatFlux: 19207.968569501394,
        heatFluxUnits: "W/m²",
        appliedHeat: 6.120000000000002,
        generatedHeat: 0,
        reactionHeat: -6.120000000364483,
        heatRateUnits: "W",
        energyBalanceRelativeError: 5.955570096632689e-11
      }
    });

    expect(html).toContain('<h2 tabindex="-1">Results</h2>');
    expect(html).toContain("24.83 °C");
    expect(html).toContain("19,208 W/m²");
    expect(html).toMatch(/Heat balance error<\/span><strong>less than 0\.1%/);
    // The solver's signed reaction read as an unexplained negative heat.
    expect(html).toContain("Heat out at fixed temperatures");
    expect(html).toContain("6.12 W");
    expect(html).not.toContain("-6.12");
  });

  test("offers to try again where the mesh failed, and leaves the reason to the answer strip", () => {
    const failed = renderPanel("mesh", { meshError: "Element quality gate failed: min Jacobian 0.01." });

    expect(failed).toMatch(/Try again<\/button>/);
    expect(failed).not.toContain("Generate mesh");
    expect(failed).not.toContain("Element quality gate failed");
    // Not shown while a mesh is actually running, and not shown when nothing failed.
    expect(renderPanel("mesh")).not.toContain("Try again");
    expect(renderPanel("mesh", {
      meshError: "Element quality gate failed.",
      meshPhaseProgress: { phase: "mesh", phaseIndex: 3, phaseCount: 8, message: "Meshing volume..." }
    })).not.toContain("Try again");
  });

  test("shows the canonical thermal solver method on the run step", () => {
    const thermalStudy: Study = { ...study, name: "Steady Thermal", type: "steady_state_thermal" };
    expect(renderPanel("run", { study: thermalStudy })).toContain("<span>Method</span><strong>Steady heat conduction</strong>");
  });

  test("does not show the selected face as a persistent right-panel banner", () => {
    const markup = renderPanel("results", { selectedFace: displayModel.faces[0] ?? null });

    expect(markup).not.toContain("Face selected:");
    expect(markup).not.toContain("selection-readout");
  });

  test("heads every step with the name it has in the outline", () => {
    const steps: Array<{ id: StepId; title: string }> = [
      { id: "model", title: "Part" },
      { id: "material", title: "Material" },
      { id: "supports", title: "Supports" },
      { id: "loads", title: "Loads" },
      { id: "mesh", title: "Mesh" },
      { id: "run", title: "Solver settings" },
      { id: "results", title: "Results" }
    ];

    for (const item of steps) {
      expect(renderPanel(item.id)).toMatch(new RegExp(`<div class="panel-header"><span class="step-tile" data-step="${item.id}" aria-hidden="true"><svg.*?</svg></span><h2 tabindex="-1">${item.title}</h2>`));
    }
    // Thermal studies talk about temperature and heat, not supports and force.
    const thermalStudy: Study = { ...study, name: "Steady Thermal", type: "steady_state_thermal" };
    expect(renderPanel("supports", { study: thermalStudy })).toContain('<h2 tabindex="-1">Temperatures</h2>');
    expect(renderPanel("loads", { study: thermalStudy })).toContain('<h2 tabindex="-1">Heat loads</h2>');
  });

  test("does not expose report generation from the results panel", () => {
    const html = renderPanel("results");

    expect(html).not.toContain("Download report");
    expect(html).not.toContain("Report");
  });

  test("hides large contextual tips until the help trigger is opened", () => {
    const modelHtml = renderPanel("model", {
      project: {
        ...project,
        geometryFiles: [{
          id: "geom-sample",
          projectId: project.id,
          filename: "bracket-demo.step",
          localPath: "examples/bracket-demo/bracket-demo.step",
          artifactKey: "project-1/geometry/bracket-display.json",
          status: "ready",
          metadata: { source: "sample", sampleModel: "bracket" }
        }]
      }
    });
    const materialHtml = renderPanel("material");

    expect(modelHtml).not.toContain("<strong>Overall dimensions</strong>");
    expect(modelHtml).not.toContain("Shows the model bounding size");
    expect(materialHtml).toContain('aria-label="Base material help"');
    expect(materialHtml).not.toContain("<strong>Base material</strong>");
    expect(materialHtml).not.toContain("Selects the material family and its nominal");
  });

  test("offers every sample in a sample project", () => {
    const html = renderPanel("model", {
      project: {
        ...project,
        geometryFiles: [{
          id: "geom-sample",
          projectId: project.id,
          filename: "bracket-demo.step",
          localPath: "examples/bracket-demo/bracket-demo.step",
          artifactKey: "project-1/geometry/bracket-display.json",
          status: "ready",
          metadata: { source: "sample", sampleModel: "bracket", sampleAnalysisType: "dynamic_structural" }
        }]
      },
      sampleAnalysisType: "dynamic_structural"
    });

    const samples = [...html.matchAll(/<button type="button" aria-label="(\w+), ([\w ]+)" aria-describedby/g)].map(([, part, analysis]) => `${part} ${analysis}`);
    expect(samples).toHaveLength(12);
    // Each part only with the analyses it teaches something about.
    expect(samples.filter((sample) => sample.endsWith("Load over time"))).toEqual(["Column Load over time", "Cantilever Load over time"]);
  });

  test("renders dynamic run settings only for dynamic structural studies", () => {
    const dynamicStudy: Study = {
      ...study,
      name: "Dynamic",
      type: "dynamic_structural",
      solverSettings: {
        startTime: 0,
        endTime: 0.1,
        timeStep: 0.005,
        outputInterval: 0.005,
        dampingRatio: 0.02,
        integrationMethod: "newmark_average_acceleration",
        loadProfile: "ramp"
      }
    };

    const dynamicHtml = renderPanel("run", { study: dynamicStudy });
    expect(dynamicHtml).toContain("Start time");
    expect(dynamicHtml).toContain("End time");
    expect(dynamicHtml).toContain("Output interval");
    expect(dynamicHtml).toContain("Load profile");
    expect(dynamicHtml).toContain("Ramp to full load");
    expect(dynamicHtml).toContain("Step load");
    expect(dynamicHtml).toContain("Quasi-static ramp");
    expect(dynamicHtml).toContain("Half-sine pulse");
    expect(dynamicHtml).toContain("The load grows evenly from zero and reaches its full value at the end time.");
    expect(dynamicHtml).toContain("<span>Saved moments</span><strong>21, every 0.005 s</strong>");
    expect(dynamicHtml).toContain("<span>Time steps</span><strong>20</strong>");
    expect(renderPanel("run")).not.toContain("Start time");
  });

  test("offers no analysis-type switch on the run panel", () => {
    // Each type is its own study, chosen in the study switcher.
    expect(renderPanel("run")).not.toContain('aria-label="Analysis type"');
  });

  test("renders selected dynamic load profile helper text", () => {
    const dynamicStudy: Study = {
      ...study,
      name: "Dynamic",
      type: "dynamic_structural",
      solverSettings: {
        startTime: 0,
        endTime: 0.1,
        timeStep: 0.005,
        outputInterval: 0.005,
        dampingRatio: 0.02,
        integrationMethod: "newmark_average_acceleration",
        loadProfile: "quasi_static"
      }
    };

    const dynamicHtml = renderPanel("run", { study: dynamicStudy });

    expect(dynamicHtml).toContain("The load grows gently from zero to its full value at the end time, which shakes the part less than an even ramp.");
  });

  test("keeps partial dynamic number edits from committing a coerced zero", () => {
    expect(editableNumberCommitValue("0.00", { lower: { value: 0.0001 } })).toBeNull();
    expect(editableNumberCommitValue("", { lower: { value: 0.0001 } })).toBeNull();
    expect(editableNumberCommitValue("0.001", { lower: { value: 0.0001 } })).toBe(0.001);
    expect(editableNumberCommitValue("0.0", { lower: { value: 0 } })).toBe(0);
  });

  test("renders the local backend and no inert fidelity control for simulation runs", () => {
    const detailedStudy: Study = {
      ...study,
      solverSettings: { backend: "opencae_core_local", fidelity: "ultra" }
    };

    const runHtml = renderPanel("run", { study: detailedStudy });
    const meshHtml = renderPanel("mesh", { displayModel: bracketModel, study: { ...detailedStudy, meshSettings: { preset: "ultra", status: "complete", summary: { nodes: 182400, elements: 119808, warnings: [], analysisSampleCount: 45000, quality: "ultra" } } } });

    expect(runHtml).toContain("Solver settings");
    // Every run is local, so a constant "Backend" row told nobody anything.
    expect(runHtml).not.toContain("Backend");
    // Fidelity is stored for older files but no solve path reads it, so it is not offered.
    expect(runHtml).not.toContain("Fidelity");
    expect(meshHtml).toContain("Ultra");
    // The heuristic sample count meant nothing to a user; the element size does (2026-09 review F5).
    expect(meshHtml).not.toContain("Analysis samples");
    expect(meshHtml).toContain("Target element size");
    expect(meshHtml).toContain("3.39 mm");
  });

  test("does not present preset fallback counts as geometry-specific mesh estimates", () => {
    const meshHtml = renderPanel("mesh", {
      displayModel: bracketModel,
      study: {
        ...study,
        meshSettings: {
          preset: "medium",
          status: "complete",
          summary: {
            nodes: 42381,
            elements: 26944,
            warnings: ["Preset fallback"],
            analysisSampleCount: 4800,
            quality: "medium",
            source: "preset_estimate"
          }
        }
      }
    });

    // "--" is the app-wide honest placeholder; the panel copy says real counts arrive with results.
    expect(meshHtml).toContain("<span>Nodes</span><strong>--</strong>");
    expect(meshHtml).toContain("<span>Elements</span><strong>--</strong>");
    expect(meshHtml).not.toContain("Reported after solve");
    // A warning count is not a warning: the strings themselves render, in view.
    expect(meshHtml).toContain('aria-label="Mesh warnings"');
    expect(meshHtml).toContain("Preset fallback");
    expect(meshHtml).toContain("Target element size");
    expect(meshHtml).not.toContain("4,800");
    expect(meshHtml).not.toContain("42,381");
    expect(meshHtml).not.toContain("26,944");
    expect(meshHtml).not.toContain("Nodes (est.)");
  });

  test("offers no backend picker: every run is local (B5)", () => {
    const runHtml = renderPanel("run", {
      study: {
        ...study,
        solverSettings: { backend: "opencae_core_local", fidelity: "standard" }
      }
    });

    // The cloud path is retired and every run executes in the browser, so a
    // backend select would be routing theater.
    expect(runHtml).not.toContain("solver-backend");
    expect(runHtml).not.toContain("Auto — runs locally in your browser");
    expect(runHtml).not.toContain("Backend");
    expect(runHtml).toContain("<span>Method</span><strong>Linear static</strong>");
    expect(runHtml).not.toContain("Local fallback");
    expect(runHtml).not.toContain("OpenCAE Core Cloud");
  });

  test("names the solver method for an omitted solver backend", () => {
    const runHtml = renderPanel("run", {
      study: {
        ...study,
        solverSettings: {}
      }
    });

    expect(runHtml).not.toContain("solver-backend");
    expect(runHtml).toContain("<span>Method</span><strong>Linear static</strong>");
    expect(runHtml).not.toContain("local core worker");
    expect(runHtml).not.toContain("OpenCAE Core Cloud");
    expect(runHtml).not.toContain("legacy backend");
  });

  test("names the solver method for eligible studies", () => {
    const eligibleDisplayModel: DisplayModel = {
      id: "display-cantilever",
      name: "cantilever demo body",
      bodyCount: 1,
      dimensions: { x: 180, y: 24, z: 24, units: "mm" },
      faces: [
        { id: "face-fixed", label: "Fixed end face", color: "#4da3ff", center: [-1.9, 0.18, 0], normal: [-1, 0, 0], stressValue: 0 },
        { id: "face-load", label: "Free end load face", color: "#f59e0b", center: [1.9, 0.18, 0], normal: [1, 0, 0], stressValue: 0 }
      ]
    };
    const eligibleStudy: Study = {
      ...study,
      materialAssignments: [{ id: "assign-1", materialId: "mat-aluminum-6061", selectionRef: "selection-top", status: "complete" }],
      constraints: [{ id: "constraint-1", type: "fixed", selectionRef: "selection-top", parameters: {}, status: "complete" }],
      loads: [{ id: "load-1", type: "force", selectionRef: "selection-top", parameters: { value: 500, units: "N", direction: [0, -1, 0] }, status: "complete" }],
      meshSettings: { preset: "medium", status: "complete" },
      solverSettings: {}
    } as Study;

    const runHtml = renderPanel("run", { study: eligibleStudy, displayModel: eligibleDisplayModel });

    expect(runHtml).toContain("<span>Method</span><strong>Linear static</strong>");
    expect(runHtml).not.toContain("local core worker");
    expect(runHtml).not.toContain("solver-backend");
  });

  test("keeps OpenFEA Core runs browser-local without container endpoint copy", () => {
    const detailedStudy: Study = {
      ...study,
      solverSettings: { backend: "opencae_core_local", fidelity: "ultra" }
    };

    const runHtml = renderPanel("run", {
      study: detailedStudy
    });

    expect(runHtml).toContain("<span>Method</span><strong>Linear static</strong>");
    expect(runHtml).not.toContain("opencae-core-preview");
    expect(runHtml).not.toContain("Expected detail");
    expect(runHtml).not.toContain("Browser OpenFEA Core CPU");
    expect(runHtml).not.toContain("FEA_CONTAINER");
    expect(runHtml).not.toContain("CalculiX");
    expect(runHtml).not.toContain("Local estimate");
    expect(runHtml).not.toContain("cloud solver endpoint");
  });

  test("shows retired cloud backend selections from old saves as the local solver's method", () => {
    const cloudStudy = {
      ...study,
      solverSettings: { backend: "opencae_core_cloud", fidelity: "ultra" }
    } as unknown as Study;

    const runHtml = renderPanel("run", {
      study: cloudStudy
    });

    expect(runHtml).toContain("<span>Method</span><strong>Linear static</strong>");
    expect(runHtml).not.toContain("OpenCAE Core Cloud");
    expect(runHtml).not.toContain("CalculiX FEA");
    expect(runHtml).not.toContain("Detailed local");
    expect(runHtml).not.toContain("Local estimate");
  });

  test("treats legacy backend selections as Auto with truthful resolution labels", () => {
    const detailedStudy = {
      ...study,
      solverSettings: { backend: "cloudflare_fea", fidelity: "ultra" }
    } as unknown as Study;

    const runHtml = renderPanel("run", {
      study: detailedStudy
    });

    // Legacy tokens are not an explicit choice; every run executes locally
    // (the only execution path since B4a).
    expect(runHtml).not.toContain("solver-backend");
    expect(runHtml).toContain("<span>Method</span><strong>Linear static</strong>");
    expect(runHtml).not.toContain("Expected detail");
    expect(runHtml).not.toContain("Browser OpenFEA Core CPU");
    expect(runHtml).not.toContain("cloud solver endpoint");
    expect(runHtml).not.toContain("http://localhost:4317");
  });

  test("shows dynamic OpenFEA Core solver details", () => {
    const dynamicStudy: Study = {
      ...study,
      name: "Dynamic",
      type: "dynamic_structural",
      solverSettings: {
        backend: "opencae_core_local",
        fidelity: "ultra",
        startTime: 0,
        endTime: 0.5,
        timeStep: 0.005,
        outputInterval: 0.005,
        dampingRatio: 0.02,
        integrationMethod: "newmark_average_acceleration",
        loadProfile: "ramp"
      }
    } as Study;

    const runHtml = renderPanel("run", { study: dynamicStudy });

    expect(runHtml).toContain("<span>Method</span><strong>Linear, step by step in time (Newmark)</strong>");
    expect(runHtml).toContain('aria-label="Start time help"');
    expect(runHtml).toContain('aria-label="End time help"');
    expect(runHtml).toContain('aria-label="Time step help"');
    expect(runHtml).toContain('aria-label="Output interval help"');
    expect(runHtml).toContain('aria-label="Load profile help"');
    expect(runHtml).toContain('aria-label="Damping ratio help"');
    expect(runHtml).not.toContain("Expected detail");
    expect(runHtml).not.toContain("Browser OpenFEA Core CPU");
    expect(runHtml).not.toContain("opencae-core-preview");
    expect(runHtml).not.toContain("external transient container");
    expect(runHtml).not.toContain("cloudflare-fea-calculix");
    expect(runHtml).not.toContain("cloudflare-queue-container");
  });

  test("warns when dynamic settings generate a very large playback frame set", () => {
    const dynamicStudy: Study = {
      ...study,
      name: "Dynamic",
      type: "dynamic_structural",
      solverSettings: {
        startTime: 0,
        endTime: 10,
        timeStep: 0.001,
        outputInterval: 0.001,
        dampingRatio: 0.02,
        integrationMethod: "newmark_average_acceleration",
        loadProfile: "ramp"
      }
    };

    expect(renderPanel("run", { study: dynamicStudy })).toContain("Many moments can make results slow to load and play.");
  });

  test("estimates dynamic frames from output interval rather than integration time step", () => {
    const dynamicStudy: Study = {
      ...study,
      name: "Dynamic",
      type: "dynamic_structural",
      solverSettings: {
        startTime: 0,
        endTime: 0.5,
        timeStep: 0.001,
        outputInterval: 0.005,
        dampingRatio: 0.02,
        integrationMethod: "newmark_average_acceleration",
        loadProfile: "ramp"
      }
    };

    expect(renderPanel("run", { study: dynamicStudy })).toContain("<span>Saved moments</span><strong>101, every 0.005 s</strong>");
  });

  test("stores a frame at every step when the output interval asks for it", () => {
    const at = (endTime: number, timeStep: number, outputInterval: number) => renderPanel("run", {
      study: {
        ...study,
        name: "Dynamic",
        type: "dynamic_structural",
        solverSettings: { startTime: 0, endTime, timeStep, outputInterval, dampingRatio: 0.02, integrationMethod: "newmark_average_acceleration", loadProfile: "ramp" }
      }
    });
    expect(at(0.1, 0.001, 0.001)).toContain("<span>Saved moments</span><strong>101, every 0.001 s</strong>");
    expect(at(0.002, 0.00001, 0.00002)).toContain("<span>Saved moments</span><strong>101, every 0.00002 s</strong>");
    // Never more often than the solver steps.
    expect(at(0.1, 0.005, 0.001)).toContain("<span>Saved moments</span><strong>21, every 0.005 s</strong>");
  });

  test("says when the largest displacement of a load over time occurs", () => {
    const html = renderPanel("results", {
      resultSummary: {
        ...resultSummary,
        maxDisplacement: 4.25,
        maxDisplacementUnits: "mm",
        transient: {
          analysisType: "dynamic_structural",
          integrationMethod: "newmark_average_acceleration",
          startTime: 0,
          endTime: 0.1,
          timeStep: 0.005,
          outputInterval: 0.005,
          dampingRatio: 0.02,
          frameCount: 21,
          peakDisplacementTimeSeconds: 0.045,
          peakDisplacement: 4.25
        }
      },
      resultFields: [
        { id: "field-stress-0", runId: "run-1", type: "stress", location: "face", values: [1], min: 1, max: 1, units: "MPa", frameIndex: 0, timeSeconds: 0 },
        { id: "field-stress-1", runId: "run-1", type: "stress", location: "face", values: [2], min: 2, max: 2, units: "MPa", frameIndex: 1, timeSeconds: 0.005 }
      ]
    });

    expect(html).toContain("<span>Time of the largest movement</span><strong>0.045 s</strong>");
  });

  test("shows X as the bracket's weakest FDM build direction for an out-of-plane force", () => {
    const bracketStudy = {
      ...study,
      materialAssignments: [{
        id: "assign",
        materialId: "mat-abs",
        selectionRef: "selection-body",
        parameters: { manufacturingProcessId: "fdm", infillDensity: 35, wallCount: 3, layerOrientation: "x" },
        status: "complete"
      }],
      namedSelections: [
        {
          id: "selection-fixed-face",
          name: "Fixed base mounting holes",
          entityType: "face",
          geometryRefs: [{ bodyId: "body", entityType: "face", entityId: "face-base-left", label: "Base mounting holes" }],
          fingerprint: "fixed"
        },
        {
          id: "selection-load-face",
          name: "Top load face",
          entityType: "face",
          geometryRefs: [{ bodyId: "body", entityType: "face", entityId: "face-load-top", label: "Top load face" }],
          fingerprint: "load"
        }
      ],
      constraints: [{ id: "fixed", type: "fixed", selectionRef: "selection-fixed-face", parameters: {}, status: "complete" }],
      // Built-in samples store model-space -Y, which renders/solves as global -Z.
      loads: [{ id: "load", type: "force", selectionRef: "selection-load-face", parameters: { value: 500, direction: [0, -1, 0] }, status: "complete" }]
    } satisfies Study;
    const xHtml = renderPanel("material", { displayModel: bracketDisplayModel, study: bracketStudy });
    const yHtml = renderPanel("material", {
      displayModel: bracketDisplayModel,
      study: {
        ...bracketStudy,
        materialAssignments: [{
          id: "assign",
          materialId: "mat-abs",
          selectionRef: "selection-body",
          parameters: { manufacturingProcessId: "fdm", infillDensity: 35, wallCount: 3, layerOrientation: "y" },
          status: "complete"
        }]
      }
    });
    const rotatedYHtml = renderPanel("material", {
      displayModel: { ...bracketDisplayModel, orientation: { x: 0, y: 0, z: 90 } },
      study: {
        ...bracketStudy,
        materialAssignments: [{
          id: "assign",
          materialId: "mat-abs",
          selectionRef: "selection-body",
          parameters: { manufacturingProcessId: "fdm", infillDensity: 35, wallCount: 3, layerOrientation: "y" },
          status: "complete"
        }]
      }
    });

    expect(xHtml).toContain('<span>Direction of the load</span><strong>X axis</strong>');
    expect(xHtml).toContain('<span>Layer response</span><strong>Across the layers, the weakest direction</strong>');
    expect(xHtml).toContain('<span>Effective modulus</span><strong>743.4 MPa</strong>');
    expect(xHtml).toContain('<span>Effective yield</span><strong>8.316 MPa</strong>');
    expect(yHtml).toContain('<span>Layer response</span><strong>Within the layers</strong>');
    expect(yHtml).toContain('<span>Effective modulus</span><strong>1,029.3 MPa</strong>');
    expect(yHtml).toContain('<span>Effective yield</span><strong>16.63 MPa</strong>');
    expect(rotatedYHtml).toContain('<span>Direction of the load</span><strong>Y axis</strong>');
    expect(rotatedYHtml).toContain('<span>Layer response</span><strong>Across the layers, the weakest direction</strong>');
  });

  test("separates the base material from its compatible manufacturing processes", () => {
    const html = renderPanel("material", {
      study: {
        ...study,
        materialAssignments: [{
          id: "assign",
          materialId: "mat-abs",
          selectionRef: "selection-body",
          parameters: { manufacturingProcessId: "fdm", infillDensity: 35, wallCount: 3, layerOrientation: "z" },
          status: "complete"
        }]
      }
    });

    expect(html).toContain("Base material");
    expect(html).toContain("ABS Plastic");
    expect(html).toContain("Thermoplastic");
    expect(html).toContain("Manufacturing process");
    expect(html).toContain("The ways to make a part of ABS Plastic.");
    expect(html).toContain('role="radiogroup" aria-label="Manufacturing process"');
    expect(html).toContain("CNC machining");
    expect(html).toContain("Injection molding");
    expect(html).toContain("FDM printing");
    expect(html).not.toContain("SLA printing");
    expect(html).toContain("FDM settings");
    expect(html).toContain("Infill density");
    expect(html).toContain("Wall count");
    expect(html).toContain("Build direction");
    expect(html).toContain("Material as calculated");
    expect(html).toContain("Effective modulus");
    expect(html).toContain("Effective density");
    expect(html).toContain("Effective yield");
    expect(html).toContain("Poisson&#x27;s ratio");
    // The selection matches the stored assignment, so there is nothing to apply.
    expect(html).toMatch(/aria-checked="true"[^>]*>.*?FDM printing/);
    expect(html).not.toContain("Apply material &amp; process");
    expect(html).not.toContain("3D printed part");
  });

  test("only shows FDM settings when FDM is the selected manufacturing process", () => {
    const cncHtml = renderPanel("material", {
      study: {
        ...study,
        materialAssignments: [{
          id: "assign",
          materialId: "mat-abs",
          selectionRef: "selection-body",
          parameters: { manufacturingProcessId: "cnc_machining" },
          status: "complete"
        }]
      }
    });

    expect(cncHtml).toContain('role="radio" aria-checked="true"');
    expect(cncHtml).toContain("CNC machining");
    expect(cncHtml).toContain("FDM printing");
    expect(cncHtml).not.toContain("FDM settings");
    expect(cncHtml).not.toContain("Infill density");
    expect(cncHtml).not.toContain("Wall count");
    expect(cncHtml).not.toContain("Build direction");
  });

  test("shows the selected payload material in applied payload mass loads", () => {
    const html = renderPanel("loads", {
      study: {
          ...study,
          loads: [{
            id: "load-1",
            type: "gravity",
            selectionRef: "selection-top",
            parameters: {
              value: 0.159,
              units: "kg",
              direction: [0, 0, -1],
              payloadMaterialId: "payload-silicon",
              payloadObject: { id: "part-8", label: "Part 8", center: [1, 2, 3] }
            },
            status: "complete"
          }]
      } as Study
    });

    expect(html).toContain("Payload mass");
    expect(html).toContain("Part 8 · Silicon");
  });

  test("turns the active meshing button into an enabled stop action", () => {
    const html = renderPanel("mesh", {
      meshPhaseProgress: {
        phase: "mesh3d",
        phaseIndex: 4,
        phaseCount: 8,
        message: "Meshing volume..."
      }
    });

    expect(html).toMatch(/<button class="outline-action wide" type="button">(?:(?!<\/button>).)*Stop meshing<\/button>/);
  });

  test("says in a few lines how the finer meshes compare, and leads to the table that has it all", () => {
    const meshCheck = { cases: [], caseId: "case-default", current: false };
    const html = renderPanel("mesh", { meshCheck });
    expect(html).toContain("Finer meshes show how far the result still depends on the mesh.");
    expect(html).toContain("Check with finer meshes</button>");
    expect(html).toContain(">Open the mesh check</button>");
    const busy = renderPanel("mesh", { meshCheck, convergenceBusy: true, convergenceProgress: "Solving the medium mesh." });
    expect(busy).toContain("Solving the medium mesh.");
    expect(busy).toContain("Stop the check</button>");
    // Only a static study can be checked.
    expect(renderPanel("mesh")).not.toContain("Open the mesh check");
  });

  test("shows an empty results state instead of fabricated numbers when no run has completed", () => {
    const html = renderPanel("results", { resultSummary: null });

    // What the run will use stands there instead.
    expect(html).toContain("What the run uses");
    expect(html).toContain("Held against all movement");
    expect(renderPanel("results", { resultSummary: null, canCancelSimulation: true, resultsPending: true })).toContain("The simulation is running.");
    // The results of another study's run do not open here.
    expect(renderPanel("results", { resultSummary: null, canCancelSimulation: true })).toContain("What the run uses");
    expect(html).not.toContain("Highest stress");
    expect(html).not.toContain("Safety factor");
    expect(html).not.toContain("Result mode");
  });

  test("lists all that is missing before a run, each with the click that closes it", () => {
    const gaps = [
      { id: "support", missing: "support" as const, task: "Hold the part", question: "", detail: "Where it is bolted.", step: "supports" as const },
      { id: "check:l", task: "Check L1", question: "", detail: "L1 needs a size above zero.", step: "loads" as const, entry: { kind: "load" as const, id: "l" } }
    ];
    const html = renderPanel("results", { resultSummary: null, gaps, study: { ...study, loads: [{ id: "l", type: "force", selectionRef: "selection-top", parameters: {}, status: "complete" }] }, setup: { isChecking: false, findings: { isHeld: false, conflict: null, movement: null, totalForce: 1500 } } });
    expect(html).toMatch(/<button[^>]*>.*?Hold the part<.*?<button[^>]*>.*?Check L1<small>L1 needs a size above zero\.<\/small>/);
    expect(html.slice(html.indexOf("What the run uses</h3>"))).toContain("1,500 N");
  });

  test("says what the run uses as far as it is known", () => {
    const load = (id: string) => ({ id, type: "force" as const, selectionRef: "selection-top", parameters: { value: 100 }, status: "complete" as const });
    const support = { id: "s", type: "fixed" as const, selectionRef: "selection-top", parameters: {}, status: "complete" as const };
    const rows = (patch: Partial<Study>, findings: SetupFindings | null, isChecking = false) => {
      const html = renderPanel("results", { resultSummary: null, study: { ...study, constraints: [support], loads: [load("a"), load("b")], ...patch } as Study, setup: { isChecking, findings } });
      return [...html.slice(html.indexOf("What the run uses</h3>")).matchAll(/lucide-(check|circle|circle-dashed)[ "][^]*?<span>(.*?)<\/span><strong>(.*?)<\/strong>/g)].map(([, icon, label, value]) => `${icon}: ${label}: ${value}`).slice(0, 2);
    };
    const found = (patch: Partial<SetupFindings>): SetupFindings => ({ isHeld: true, conflict: null, movement: null, totalForce: 200, ...patch });
    const loadCase = (id: string, enabled = true) => ({ id, name: id, loadIds: [id], enabled });
    expect(rows({}, found({}))).toEqual(["check: Loads added up: 200 N", "check: Held against all movement: Yes"]);
    expect(rows({}, found({ totalForce: 0 }))[0]).toBe("check: Loads added up: 0 N, they cancel out");
    expect(rows({ loadCases: [loadCase("a"), loadCase("b", false)] }, found({ totalForce: 100 }))[0]).toBe("check: Load: 100 N");
    expect(rows({ loadCases: [loadCase("a"), loadCase("b")] }, found({ totalForce: null }))[0]).toBe("check: Loads: 2 load cases");
    // No check mark for what only a run tells, or what the last one denied.
    expect(rows({}, null, true)[1]).toBe("circle-dashed: Held against all movement: Checking");
    expect(rows({}, null)[1]).toBe("circle-dashed: Held against all movement: Checked when it runs");
    expect(rows({}, found({ isHeld: false }))[1]).toBe("circle: Held against all movement: No, the last run found it free");
  });

  test("a row that changes the study says so instead of pointing somewhere", () => {
    const gaps = [{ id: "hold", missing: "hold" as const, task: "The part can slide along X", question: "", detail: "", step: "supports" as const }];
    const row = (hold: MovementNote["hold"]) => renderPanel("results", { resultSummary: null, gaps, setup: { isChecking: false, findings: { isHeld: false, conflict: null, totalForce: null, movement: { isRefused: true, title: "", detail: "", short: "X free", step: "supports", bodies: [], hold } } } }).match(/The part can slide along X.*?<\/button>/)![0];
    expect(row({ constraints: [], does: "FS 1 also holds X" })).toContain("<strong>Hold it there too</strong>");
    expect(row(null)).toContain("lucide-chevron-right");
  });

  test("reads from the goal to the checks, the figures, the details and last the downloads", () => {
    const markup = renderPanel("results", {
      resultSummary: solvedSummary({ corner: 150, rest: 60 }),
      onGenerateReport: vi.fn(),
      onExportResultPng: vi.fn(),
      onExportResultHtml: vi.fn(),
      onExportResultData: vi.fn()
    });
    const order = ['aria-label="Goal"', 'aria-label="Sharp inside corner"', 'aria-label="Can it be trusted?"', 'aria-label="Figures"', "Run details", 'aria-label="Export"'].map((part) => markup.indexOf(part));

    expect(order.every((position) => position > -1)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(markup).toMatch(/<details class="collapsible-section"><summary class="collapsible-summary"><span class="collapsible-title">Run details/);
    // The full provenance rows are still in the panel, inside Run details.
    expect(markup).toContain("Result source");
    // The main button of the window is in the answer strip.
    expect(markup).not.toMatch(/class="[^"]*\bprimary\b/);
  });

  test("says on how many nodes and elements it was solved, planned counts marked as estimates", () => {
    const details = (counts: Partial<Parameters<typeof renderPanel>[1]>) => renderPanel("results", { resultSummary: solvedSummary({ corner: 150, rest: 60 }), ...counts }).split("Run details")[1]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(details({ solverMeshSummary: { nodes: 5132, elements: 18345, warnings: [], source: "core_solver" } })).toContain("Nodes 5,132 Elements 18,345 Solver");
    expect(details({ solverMeshSummary: { nodes: 182400, elements: 119808, warnings: [], analysisSampleCount: 45000, quality: "ultra" } })).toContain("Nodes 182,400 (est.) Elements 119,808 (est.)");
    expect(details({ resultSummary: { ...solvedSummary({ rest: 60 }), solveRecord: undefined } })).not.toMatch(/ (Nodes|Elements) /);
  });

  test("says it of the mesh that was solved, also once the part has another one", () => {
    const summary = { nodes: 2_053, elements: 1_104, warnings: [], source: "wasm_openfea" };
    const html = renderPanel("results", { study: { ...study, meshSettings: { ...study.meshSettings, status: "complete", summary } } as Study, resultSummary: solvedSummary({ rest: 60 }) });
    expect(html.split("Run details")[1]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")).toContain("Nodes 4,941 Elements 2,880 Solver");
  });

  test("says why the colors can end below the peak, where they are averages", () => {
    const field = { id: "s", runId: "run", type: "stress" as const, location: "node" as const, values: [1, 2], min: 1, max: 2, units: "MPa" };
    const panel = (surfaceMeshRef?: string) => renderPanel("results", { resultSummary: solvedSummary({ corner: 150, rest: 60 }), resultFields: [{ ...field, surfaceMeshRef }] });
    expect(panel("surface")).toContain("highest stress in one element, not averaged");
    expect(panel()).not.toContain("not averaged");
  });

  test("gives the footer of Results to its downloads", () => {
    // They portal into it on screen. In static markup the slot is empty and
    // the actions stay inline, so neither copy is ever lost.
    const html = renderPanel("results", { onGenerateReport: vi.fn() });
    expect(html).toContain('<div class="panel-footer"></div>');
    expect(html).toContain('aria-label="Export" aria-haspopup="menu"');
  });

  test("offers the report among the downloads, with its busy and error states", () => {
    const busy = renderPanel("results", { onGenerateReport: vi.fn(), reportBusy: true });
    const failed = renderPanel("results", { onGenerateReport: vi.fn(), reportError: "Capture failed." });

    expect(resultExportItems({ onGenerateReport: async () => {} }, "state").map(({ label }) => label)).toEqual(["Report (PDF)"]);
    expect(busy).toContain("Making the report…");
    expect(failed).toContain('role="alert"');
    expect(failed).toContain("Capture failed.");
  });

  test("collapses the downloads into one closed export menu trigger", () => {
    const idle = renderPanel("results", {
      onExportResultPng: vi.fn(),
      onExportResultHtml: vi.fn(),
      onExportResultData: vi.fn(),
      onSaveProject: vi.fn()
    });

    expect(idle).toContain('aria-haspopup="menu"');
    expect(idle).toContain('aria-expanded="false"');
    expect(idle).toContain(">Export<");
    // The formats live in the popover, so nothing but the trigger renders closed.
    expect(idle).not.toMatch(/PNG|HTML|CSV|VTU|Project file/);
  });

  test("surfaces each export's busy state on the collapsed trigger", () => {
    const pngBusy = renderPanel("results", { onExportResultPng: vi.fn(), pngExportBusy: true });
    const htmlBusy = renderPanel("results", { onExportResultHtml: vi.fn(), htmlExportBusy: true });
    const csvBusy = renderPanel("results", { onExportResultData: vi.fn(), dataExportBusy: "csv" });
    const vtuBusy = renderPanel("results", { onExportResultData: vi.fn(), dataExportBusy: "vtu" });

    expect(pngBusy).toContain("Making the picture…");
    expect(htmlBusy).toContain("Making the page…");
    expect(csvBusy).toContain("Making the table…");
    expect(vtuBusy).toContain("Making the ParaView file…");
  });

  test("keeps export error alerts outside the menu so failures stay visible when it closes", () => {
    const pngFailed = renderPanel("results", { onExportResultPng: vi.fn(), pngExportError: "PNG capture failed." });
    const dataFailed = renderPanel("results", { onExportResultData: vi.fn(), dataExportError: "Canonical mesh mismatch." });

    expect(pngFailed).toContain('role="alert"');
    expect(pngFailed).toContain("PNG capture failed.");
    expect(dataFailed).toContain('role="alert"');
    expect(dataFailed).toContain("Canonical mesh mismatch.");
  });

  test("disables the export trigger only when every format is unavailable", () => {
    const running = renderPanel("results", {
      onExportResultPng: vi.fn(),
      onExportResultData: vi.fn(),
      reportDisabled: true
    });
    const runningWithProject = renderPanel("results", {
      onExportResultPng: vi.fn(),
      onExportResultData: vi.fn(),
      onSaveProject: vi.fn(),
      reportDisabled: true
    });

    expect(running).toContain('disabled="" aria-label="Export"');
    expect(runningWithProject).toContain('aria-label="Export" aria-haspopup="menu"');
    expect(runningWithProject).not.toContain('disabled="" aria-label="Export"');
    // Then the menu itself says which wait and why.
    const items = resultExportItems({ onExportResultPng: vi.fn(), onSaveProject: vi.fn(), reportDisabled: true }, "state");
    expect(items.map(({ id, unavailable }) => [id, Boolean(unavailable)])).toEqual([["png", true], ["project", false]]);
    // One file at a time.
    const busy = { onExportResultPng: vi.fn(), onSaveProject: vi.fn(), pngExportBusy: true };
    expect(exportAtWork(busy)).toBe("Making the picture…");
    expect(resultExportItems(busy, "state").every(({ unavailable }) => unavailable)).toBe(true);
  });

  test("hides the sample Volume and Mass rows for blank and uploaded projects", () => {
    const blankHtml = renderPanel("model");
    const uploadedHtml = renderPanel("model", {
      project: {
        ...project,
        geometryFiles: [{
          id: "geom-upload",
          projectId: project.id,
          filename: "fixture.step",
          localPath: "uploads/fixture.step",
          artifactKey: "project-1/geometry/uploaded-display.json",
          status: "ready",
          metadata: { source: "local-upload" }
        }]
      }
    });
    expect(blankHtml).not.toContain("<span>Volume</span>");
    expect(blankHtml).not.toContain("<span>Mass</span>");
    expect(uploadedHtml).not.toContain("<span>Volume</span>");
    expect(uploadedHtml).not.toContain("<span>Mass</span>");
  });

  async function renderSampleModelPanel(sample: "bracket" | "plate" | "cantilever", materialId?: string) {
    const opened = await createLocalSampleProject(sample, "static_stress", "2026-01-01T00:00:00.000Z");
    const sampleStudy = opened.project.studies[0]!;
    return renderPanel("model", {
      project: opened.project,
      displayModel: opened.displayModel,
      sampleModel: sample,
      study: materialId
        ? { ...sampleStudy, materialAssignments: sampleStudy.materialAssignments.map((assignment) => ({ ...assignment, materialId, parameters: {} })) }
        : sampleStudy
    });
  }

  test("derives sample volume from the solver block and mass from the assigned material", async () => {
    // Cantilever: 180 x 24 x 24 mm structured block = 103,680 mm^3.
    const aluminumHtml = await renderSampleModelPanel("cantilever", "mat-aluminum-6061");
    const steelHtml = await renderSampleModelPanel("cantilever", "mat-steel");
    expect(aluminumHtml).not.toContain("simplified bracket");
    expect(aluminumHtml).toContain("103,680 mm");
    expect(aluminumHtml).toContain("279.9 g");
    expect(steelHtml).toContain("103,680 mm");
    expect(steelHtml).toContain("813.9 g");
  });

  test("reports the bracket's volume and mass from the procedural solid that is solved", async () => {
    // The Bracket Demo solves a procedural bracket, not a STEP file: 93,203.7 mm^3,
    // so 251.6 g of 6061 aluminum (the old hard-coded figure was 111 g). Modal
    // total mass on the meshed solid reads 0.254 kg because faceted bores remove
    // about 0.9% less material than true cylinders.
    const bracketHtml = await renderSampleModelPanel("bracket", "mat-aluminum-6061");
    expect(bracketHtml).toContain("93,203.7 mm");
    expect(bracketHtml).toContain("251.6 g");
    expect(bracketHtml).not.toContain("111 g");
    expect(bracketHtml).toContain("simplified bracket");
  });

  test("reports the beam's own mass without its payload", async () => {
    const beamHtml = await renderSampleModelPanel("plate", "mat-aluminum-6061");

    // 160 x 11.79 x 15.16 mm structural beam at 2700 kg/m^3; the payload is a load.
    expect(beamHtml).toContain("28,592.6 mm");
    expect(beamHtml).toContain("77.2 g");
  });

  test("renders an accessible repair action when uploaded STEP surfaces are open", () => {
    const html = renderPanel("model", {
      project: uploadedStepProject("repairable", "Open boundary loops were detected in this STEP model."),
      onRepairModel: vi.fn()
    });

    expect(html).toContain('<p class="panel-warning" role="alert">');
    expect(html).toContain("Open boundary loops were detected in this STEP model.");
    expect(html).toContain("Close the gaps");
    expect(html).not.toContain('<button class="outline-action wide" type="button" disabled="">');
  });

  test("disables the repair action and shows progress while fixing STEP surfaces", () => {
    const html = renderPanel("model", {
      project: uploadedStepProject("repairable"),
      onRepairModel: vi.fn(),
      isRepairingModel: true
    });

    expect(html).toMatch(/<button class="outline-action wide" type="button" disabled="">[\s\S]*Closing the gaps…<\/button>/);
    expect(html).not.toContain("Close the gaps");
  });

  test("confirms when uploaded STEP geometry was repaired", () => {
    const html = renderPanel("model", {
      project: uploadedStepProject("repaired")
    });

    expect(html).toContain("The gaps of this part were closed here. Compare its shape with the real one");
    expect(html).not.toContain("Close the gaps");
  });

  test("offers the repair for a part that is inside out, without a word of gaps in it", () => {
    const project = uploadedStepProject("repairable", "The faces of this part point inwards, as if turned inside out. Close the gaps turns them round.");
    Object.assign(project.geometryFiles[0]!.metadata.stepGeometry as object, { inspection: { issue: "inside_out" } });
    const html = renderPanel("model", { project, onRepairModel: vi.fn() });
    expect(html).toContain("point inwards");
    expect(html).toContain("Nothing else of the shape is changed. Check the shape afterwards.");
    expect(html).toMatch(/Close the gaps<\/button>/);
    expect(html).not.toMatch(/has gaps|Small gaps/);
  });

  test("says what of a repaired part is a guess", () => {
    const repaired = uploadedStepProject("repaired");
    Object.assign(repaired.geometryFiles[0]!.metadata.stepGeometry as object, { repair: { doubts: ["curved-face", "several-new-faces", "from-a-newer-version"] } });
    const html = renderPanel("model", { project: repaired });

    for (const sentence of ["A new face is curved", "More than one face was missing", "Some of its shape is a guess.", "Look at the part and compare it with the real one"]) expect(html).toContain(sentence);
    expect(html).toContain("panel-warning");
  });

  test("shows an unrepairable STEP warning without offering an automatic fix", () => {
    const html = renderPanel("model", {
      project: uploadedStepProject("unrepairable", "Automatic repair could not close every surface.")
    });

    expect(html).toContain('<p class="panel-warning" role="alert">');
    expect(html).toContain("Automatic repair could not close every surface.");
    expect(html).not.toContain("Close the gaps");
  });

  test("surfaces a post-failure repair action on both the Model and Mesh steps", () => {
    const repairableProject = uploadedStepProject(
      "repairable",
      "Automatic repair can re-close this model's faces."
    );

    for (const activeStep of ["model", "mesh"] as const) {
      const html = renderPanel(activeStep, {
        project: repairableProject,
        onRepairModel: vi.fn()
      });
      expect(html).toContain("Automatic repair can re-close this model&#x27;s faces.");
      expect(html).toContain("Close the gaps");
    }
  });

  test("surfaces the honest re-export warning on both the Model and Mesh steps", () => {
    const unrepairableProject = uploadedStepProject(
      "unrepairable",
      "Automatic repair cannot close this model. Re-export it from CAD as a solid body."
    );

    for (const activeStep of ["model", "mesh"] as const) {
      const html = renderPanel(activeStep, { project: unrepairableProject });
      expect(html).toContain("Automatic repair cannot close this model. Re-export it from CAD as a solid body.");
      expect(html).not.toContain("Close the gaps");
    }
  });

  test("offers the parametric part builder in the model panel", () => {
    const html = renderPanel("model");
    expect(html).toContain("Build a simple part");
    expect(html).toContain("Use this part");
    expect(html).toContain("Download .step");
  });
  test("names every importable geometry format from one source", () => {
    // The file input accepted .obj while the help text listed only STEP, STP,
    // and STL — three copies of the list, one stale since OBJ landed.
    const html = renderPanel("model", { study: { ...study, geometryScope: [] } as Study });
    expect(html).toContain('accept=".step,.stp,.stl,.obj"');
    expect(SUPPORTED_GEOMETRY_FORMAT_LABEL).toBe("STEP, STP, STL, or OBJ");
  });

  test("states the constraint for a dynamic setting draft that will not commit", () => {
    // A "-1" End time stayed visible while Estimated frames kept using the
    // previous value and Run stayed enabled — the field and the computation
    // disagreed with nothing on screen saying which one Run would use.
    expect(dynamicSettingConstraintMessage({ lower: { value: 0.005 } }, "s")).toBe("Enter a number of at least 0.005 s.");
    expect(editableNumberCommitValue("-1", { lower: { value: 0.005 } })).toBeNull();
    expect(editableNumberCommitValue("0.05", { lower: { value: 0.005 } })).toBe(0.05);
  });
});

describe("2026-09 interaction review stage 0 guards", () => {
  test("announces preview-only STL/OBJ geometry on the Mesh step and disables meshing (D6)", () => {
    const stlModel: DisplayModel = { ...displayModel, visualMesh: { format: "stl", filename: "cube.stl", contentBase64: "" } };
    const html = renderPanel("mesh", { displayModel: stlModel });

    expect(html).toContain("it holds triangles and no solid");
    expect(html).toMatch(/<button class="outline-action wide" type="button" disabled=""[^>]*>(?:(?!<\/button>).)*Generate mesh/);
    expect(renderPanel("mesh")).not.toContain("triangle mesh");
  });

  test("drops the direction phrase for thermal loads, which have none (D21)", () => {
    const thermal = StudySchema.parse({
      ...study,
      type: "steady_state_thermal",
      loads: [{ id: "flux-1", type: "heat_flux", selectionRef: "selection-top", parameters: { value: 10000, units: "W/m²" }, status: "complete" }]
    });
    const html = renderPanel("loads", { study: thermal });

    expect(html).toContain('<span class="load-mark">L1</span> · Heat flux 10,000\u00a0W/m²');
    expect(html).not.toContain("direction");
  });
});

describe("workspace notice (2026-09 review F7)", () => {
  test("renders the workspace notice with a link to the step it is about", () => {
    const notice: WorkspaceNotice = { key: "run:done", tone: "success", title: "Results are ready", message: "The run has finished.", step: "results", stepLabel: "Results" };
    const banner = (activeStep: StepId, overrides: Partial<WorkspaceNotice> = {}) => renderToStaticMarkup(
      <WorkspaceNoticeBanner notice={{ ...notice, ...overrides }} activeStep={activeStep} onDismiss={vi.fn()} onGoToStep={vi.fn()} />
    );
    const html = banner("material");

    expect(html).toContain('class="workspace-notice success"');
    expect(html).toContain("<p><strong>Results are ready</strong>. The run has finished.</p>");
    expect(html).toContain("Go to Results");
    expect(html).toContain('aria-label="Dismiss notice"');
    // On the step itself the link is redundant.
    expect(banner("results")).not.toContain("Go to Results");
    expect(banner("results", { tone: "error" })).toContain('role="alert"');
  });

  test("the notice floats over the viewer instead of heading the side panel", () => {
    // In the panel it pushed every control down when it appeared and back up on dismiss.
    expect(rightPanelSource).not.toContain("<WorkspaceNoticeBanner");
    const viewerPaneSource = readFileSync(resolve(__dirname, "workspace/ViewerPane.tsx"), "utf8").replace(/\r\n/g, "\n");
    expect(viewerPaneSource).toMatch(/<div className="viewer-column">\n\s*\{inPhoneFrame \|\| isComparing \? <WorkspaceNoticeOverlay \/> : null\}/);
    // A wide window has it among the cards over the part.
    expect(readFileSync(resolve(__dirname, "../WorkspaceApp.tsx"), "utf8").replace(/\r\n/g, "\n")).toMatch(/<div className="cards-foot">\n\s*\{isComparing \? null : <WorkspaceNoticeOverlay \/>\}/);
  });
});

describe("mesh step shows the size it asks for and the mesh it made (2026-09 review D13, F5)", () => {
  test("states the target element size for the preset", () => {
    expect(renderPanel("mesh", { displayModel: bracketModel })).toContain("target element size 6.87 mm");
    // A model the app cannot mesh has no size of its own to state.
    expect(renderPanel("mesh")).not.toContain("element size 7.5 mm");
  });

  test("says at the mesh when elements are folded over, for the solver will reject them", () => {
    const withFolded = (tet10NonPositiveDetJ: number): Study => ({
      ...study,
      meshSettings: { preset: "medium", status: "complete", summary: { nodes: 1030, elements: 489, warnings: [], source: "wasm_gmsh", qualityMetrics: { elementType: "Tet10", elementCount: 489, metrics: {}, worstElements: [], flagged: { any: 1, tet10NonPositiveDetJ } } } as unknown as Study["meshSettings"]["summary"] }
    });
    expect(renderPanel("mesh", { study: withFolded(1) })).toMatch(/<p class="panel-warning" role="alert">.*?1 element is folded over, and the solver will not take it\. Generate the mesh at another element size\./);
    expect(renderPanel("mesh", { study: withFolded(0) })).not.toContain("folded");
  });

  test("offers to show the generated mesh only when a real volume mesh exists", () => {
    const meshed: Study = {
      ...study,
      meshSettings: { preset: "medium", status: "complete", summary: { nodes: 1030, elements: 489, warnings: [], source: "wasm_gmsh", artifacts: { actualCoreModel: { model: {} } } } as Study["meshSettings"]["summary"] }
    };
    expect(renderPanel("mesh", { study: meshed, onShowMesh: vi.fn() })).toContain("Show mesh in viewer");
    expect(renderPanel("mesh", { study: meshed, meshShown: true, onShowMesh: vi.fn() })).toMatch(/class="secondary wide mesh-view-toggle" aria-pressed="true">.*?Hide mesh/);
    const estimated: Study = { ...study, meshSettings: { preset: "medium", status: "complete", summary: { nodes: 10, elements: 4, warnings: [] } } };
    expect(renderPanel("mesh", { study: estimated })).not.toContain("Show mesh in viewer");
  });
});

describe("run readiness, tier labels and result capture locks", () => {
  const estimateProvenance = { kind: "local_estimate", solver: "opencae-local-heuristic", solverVersion: "0.1.0", meshSource: "actual_volume_mesh", resultSource: "computed", units: "mm-N-s-MPa" } as const;
  const previewProvenance = { kind: "local_estimate", solver: "opencae-core-preview-sdof", solverVersion: "0.1.0", meshSource: "structured_block_proxy", resultSource: "computed_preview", units: "mm-N-s-MPa" } as const;

  test("drops the hard-coded version and the Estimate-tier wording from the Run panel", () => {
    const html = renderPanel("run");
    expect(html).not.toContain("<span>Version</span>");
    expect(html).not.toContain("0.1.0");
    expect(html).not.toContain("estimate stress");
    expect(html).toContain("Finds the movement and stress once the loads have settled.");
  });

  test("holds the goal of a static study against what was found, and names the place that is still open", () => {
    const html = renderPanel("results", { resultSummary: solvedSummary({ corner: 150, rest: 60 }) });
    expect(html).toMatch(/<tr data-state="open"><th scope="row">Safety factor, at least 2<span class="goal-bar" data-state="open" style="--at:0\.\d+" aria-hidden="true"><i><\/i><\/span><small>Away from the sharp inside corner<\/small><button class="text-button" type="button">Show where<\/button><\/th><td>4\.6<\/td><td><svg[^>]*>.*?<\/svg>Open<\/td><\/tr>/);
    // The corner decides before the loads are 2.3 times larger.
    expect(html).not.toContain("Load multiplier");
    expect(renderPanel("results", { resultSummary: solvedSummary({ rest: 60 }) })).toMatch(/Load multiplier to the goal<\/span><strong>2\.3×, 1,150\sN<\/strong>/);
    expect(html).toContain("Set your own goal");
    const point = html.match(/aria-label="Sharp inside corner">[\s\S]*?<\/section>/)![0];
    expect(point).toMatch(/On this mesh it is 150\sMPa, a safety factor of 1\.84\./);
    expect(point).toMatch(/Stress within 5\smm of it is left out\./);
    expect(point).toContain("Use a part with fillets");
    expect(point).toContain("Accept…");
    // The highest stress of the whole part is not the one the goal is held against.
    expect(html).toContain("<span>Highest stress, whole part</span>");

    const missed = renderPanel("results", { resultSummary: solvedSummary({ rest: 200 }) });
    expect(missed).toMatch(/<tr data-state="missed">.*?<td>1\.38<\/td><td><svg[^>]*>.*?<\/svg>Missed<\/td>/);
    expect(missed).not.toContain("whole part");
    const nothingAsked = renderPanel("results", { study: { ...study, goal: {} } as Study, resultSummary: solvedSummary({ rest: 200 }) });
    expect(nothingAsked).not.toContain("<table>");
    expect(nothingAsked).toContain("Set a goal");
    // With nothing asked there is nothing the corner could be in the way of.
    const cornerWithoutGoal = renderPanel("results", { study: { ...study, goal: {} } as Study, resultSummary: solvedSummary({ corner: 300, rest: 60 }) });
    expect(cornerWithoutGoal).toContain("<span>Left out</span>");
    expect(cornerWithoutGoal).not.toContain("Not in the way");
  });

  test("lists the safety factor with the figures wherever no goal above has it", () => {
    const factorRow = (overrides: object) => renderPanel("results", { resultSummary: solvedSummary({ rest: 60 }), ...overrides }).includes("<span>Lowest safety factor");
    expect(factorRow({})).toBe(false);
    expect(factorRow({ resultsOutdated: true })).toBe(true);
    expect(factorRow({ resultSummary: { ...solvedSummary({ rest: 60 }), provenance: estimateProvenance } })).toBe(true);
    expect(factorRow({ study: { ...study, goal: { maxDisplacementMm: 1 } } as Study })).toBe(true);
  });

  test("the part says how fillets get into it while its sharp corner is open", () => {
    const model = (stress: { corner?: number; rest: number }) => renderPanel("model", { resultSummary: solvedSummary(stress) });
    expect(model({ corner: 150, rest: 60 })).toContain("add them in your CAD program and load its STEP file here. Supports and loads have to be placed again.");
    expect(model({ rest: 60 })).not.toContain("CAD program");
  });

  test("shows the reason an open point was accepted for, and the one that lapsed", () => {
    const answer = answerFor({ project, study, displayModel, result: { summary: solvedSummary({ corner: 150, rest: 60 }), variants: [], outdatedBy: null } })!;
    const [point] = answer.openPoints;
    const panel = (patch: object) => renderPanel("results", { resultSummary: solvedSummary({ corner: 150, rest: 60 }), answer: { ...answer, openPoints: [{ ...point!, ...patch }] } });
    const accepted = panel({ blocks: false, acceptedReason: "Real radius 3 mm.", note: "You accepted the sharp corner: Real radius 3 mm." });
    expect(accepted).toContain("You accepted the sharp corner: Real radius 3");
    expect(accepted).toContain("Take it back");
    expect(panel({ lapsedReason: "Real radius 3 mm." })).toContain("It was accepted for a setup that has changed since: Real radius 3\u00a0mm.");
  });

  test("answers whether the result can be trusted: a line that sums up, the open checks, and the passed ones folded", () => {
    const html = renderPanel("results", { resultSummary: solvedSummary({ corner: 48.4, rest: 40 }), answerActions: [{ action: { id: "check_finer_meshes", caseId: "" }, label: "Check with finer meshes" }] });
    const trust = html.match(/<section class="result-part result-trust"[\s\S]*?<\/section>/)![0];
    expect(trust).toContain('<span data-status="check">');
    expect(trust).toContain("2,880\u00a0quadratic tetrahedra (Tet10)");
    // Each open line says what to do about it, and each line carries its verdict as text.
    expect(trust).toContain("It has not been checked yet how much the result changes with finer meshes.");
    expect(trust).toContain(">Check with finer meshes</button>");
    expect(trust.match(/<li /g)).toHaveLength(trust.match(/role="img" aria-label="(Pass|Check|Concern)"/g)!.length);
    // 1.17e-10 against a 1e-10 target is not worth a warning.
    expect(trust).toContain('<li data-status="pass" data-check="residual">');
    // Open checks lead; the passed ones fold away below them.
    expect(trust.indexOf('data-status="check" data-check="convergence"')).toBeLessThan(trust.indexOf("checks passed"));
    expect(trust.indexOf("checks passed")).toBeLessThan(trust.indexOf('<li data-status="pass"'));
    expect(html).not.toContain("partially converged");
  });

  test("a transient result scales the loads instead of quoting its last frame's reaction as the load", () => {
    const transient = { analysisType: "dynamic_structural" as const, startTime: 0, endTime: 0.1, timeStep: 0.005, outputInterval: 0.005, frameCount: 21, peakDisplacementTimeSeconds: 0.1, peakDisplacement: 1 };
    const dynamic = StudySchema.parse({ ...study, type: "dynamic_structural", solverSettings: {} });
    const html = renderPanel("results", { study: dynamic, resultSummary: { ...resultSummary, maxStress: 48.4, safetyFactor: 5.7, reactionForce: 500, provenance: computedProvenance, transient } });
    expect(html).toContain("<span>Load multiplier to the limit</span><strong>5.7×</strong>");
  });

  test("loads that push against each other are scaled by a factor, not by what is left of them at the supports", () => {
    const html = renderPanel("results", { resultSummary: { ...solvedSummary({ rest: 46 }), reactionForce: 50, loadSummary: { appliedLoadMagnitude: 1950 } } });
    expect(html).toContain("<span>Load multiplier to the goal</span><strong>3×</strong>");
  });

  test("names the source beside the title where it is not a computed result of the study as it is", () => {
    const computed = renderPanel("results", { resultSummary: { ...resultSummary, provenance: computedProvenance } });
    expect(computed).not.toContain("result-source");
    // There it is one of the checks that passed.
    expect(computed).toMatch(/data-check="source".*?<strong>Computed FEA<\/strong>/);
    const outdated = renderPanel("results", { resultSummary: { ...resultSummary, provenance: computedProvenance }, resultsOutdated: true });
    expect(outdated).toMatch(/<div class="panel-header"><span class="step-tile" .*?<\/span><h2 tabindex="-1">Results<\/h2>.*?<span class="result-source" title="[^"]+">Outdated<\/span>/);

    const estimate = renderPanel("results", { resultSummary: { ...resultSummary, provenance: estimateProvenance } });
    expect(estimate).toMatch(/<span class="result-source approximation" title="[^"]+">Estimate, not FEA<\/span>/);
    expect(estimate).not.toContain("Computed FEA");
    // An estimate is not held against the goal.
    expect(estimate).not.toContain('aria-label="Goal"');

    const preview = renderPanel("results", { resultSummary: { ...resultSummary, provenance: previewProvenance } });
    expect(preview).toMatch(/<span class="result-source approximation" title="[^"]+">Preview \(coarse proxy\)<\/span>/);
    expect(preview).not.toContain("Computed FEA");

    const imported = renderPanel("results", { resultSummary: { ...resultSummary, provenance: { ...computedProvenance, importedFromFile: true } } });
    expect(imported).toMatch(/<span class="result-source unknown" title="[^"]*Run the study again to confirm them\.[^"]*">From project file<\/span>/);
    expect(imported).toContain("Run the study again to confirm them.");
    expect(imported).not.toContain("Computed FEA");
    expect(imported).not.toMatch(/estimate, not/i);

    const unlabeled = renderPanel("results");
    expect(unlabeled).toMatch(/<span class="result-source unknown" title="[^"]+">Unverified source<\/span>/);
  });

  test("labels thermal and modal results with their tier too", () => {
    const thermal = renderPanel("results", {
      study: { ...study, type: "steady_state_thermal" },
      resultSummary: {
        analysisType: "steady_state_thermal", minTemperature: 20, maxTemperature: 25, temperatureUnits: "°C", maxHeatFlux: 1, heatFluxUnits: "W/m²",
        appliedHeat: 1, generatedHeat: 0, reactionHeat: -1, heatRateUnits: "W", energyBalanceRelativeError: 0, provenance: computedProvenance
      } as ResultSummary
    });
    expect(thermal).not.toContain("result-source");
    expect(thermal).toMatch(/data-check="source".*?<strong>Computed FEA<\/strong>/);
    const modal = renderPanel("results", {
      study: { ...study, type: "modal_analysis", solverSettings: { modeCount: 1 } } as Study,
      resultSummary: { analysisType: "modal_analysis", requestedModeCount: 1, convergedModeCount: 1, modes: [{ modeIndex: 1, frequencyHz: 80, eigenvalue: 1, scaledResidual: 1e-8, fieldId: "mode-1" }] } as ResultSummary
    });
    expect(modal).toMatch(/<span class="result-source unknown" title="[^"]+">Unverified source<\/span>/);
  });

  test("announces the errors of the report and the exports for modal and thermal results", () => {
    const modal = renderPanel("results", {
      study: { ...study, type: "modal_analysis", solverSettings: { modeCount: 1 } } as Study,
      onGenerateReport: vi.fn(),
      reportError: "Report images are still being saved.",
      resultSummary: { analysisType: "modal_analysis", requestedModeCount: 1, convergedModeCount: 1, modes: [{ modeIndex: 1, frequencyHz: 80, eigenvalue: 1, scaledResidual: 1e-8, fieldId: "mode-1" }] } as ResultSummary
    });
    expect(modal).toMatch(/<p class="panel-warning" role="alert">[\s\S]*?Report images are still being saved\.<\/span><\/p>/);

    const thermal = renderPanel("results", {
      study: { ...study, type: "steady_state_thermal" },
      onGenerateReport: vi.fn(),
      reportError: "The report could not be made.",
      pngExportError: "PNG failed.",
      htmlExportError: "HTML failed.",
      resultSummary: {
        analysisType: "steady_state_thermal", minTemperature: 20, maxTemperature: 25, temperatureUnits: "°C", maxHeatFlux: 1, heatFluxUnits: "W/m²",
        appliedHeat: 1, generatedHeat: 0, reactionHeat: -1, heatRateUnits: "W", energyBalanceRelativeError: 0
      } as ResultSummary
    });
    expect(thermal).toMatch(/role="alert">[\s\S]*?The report could not be made\.<\/span><\/p>/);
    expect(thermal).toMatch(/role="alert">[\s\S]*?PNG failed\.<\/span><\/p>/);
    expect(thermal).toMatch(/role="alert">[\s\S]*?HTML failed\.<\/span><\/p>/);
  });

  test("labels FDM effective properties as a homogenized approximation in view", () => {
    const html = renderPanel("material", {
      study: {
        ...study,
        materialAssignments: [{
          id: "assign",
          materialId: "mat-abs",
          selectionRef: "selection-body",
          parameters: { manufacturingProcessId: "fdm", infillDensity: 35, wallCount: 3, layerOrientation: "z" },
          status: "complete"
        }]
      }
    });
    const properties = html.indexOf("Effective yield");
    const note = html.indexOf("One average material for the whole print (approximation)");
    expect(properties).toBeGreaterThan(-1);
    expect(note).toBeGreaterThan(properties);
    expect(html).toContain("averaged into one uniform solid");
  });
});

describe("live review follow-ups: mesh tick, outdated verdict, thermal wording, type switch", () => {
  test("holds outdated figures against no goal and marks them where they stand", () => {
    const current = renderPanel("results", { resultSummary: solvedSummary({ rest: 60 }) });
    expect(current).toContain('<section class="result-part" aria-label="Figures">');
    const outdated = renderPanel("results", { resultSummary: solvedSummary({ rest: 60 }), resultsOutdated: true });
    expect(outdated).toContain('<section class="result-part outdated" aria-label="Figures">');
    expect(outdated).not.toContain('aria-label="Goal"');

    const thermal = renderPanel("results", {
      study: { ...study, type: "steady_state_thermal" },
      resultsOutdated: true,
      resultSummary: {
        analysisType: "steady_state_thermal", minTemperature: 20, maxTemperature: 25, temperatureUnits: "°C", maxHeatFlux: 1, heatFluxUnits: "W/m²",
        appliedHeat: 1, generatedHeat: 0, reactionHeat: -1, heatRateUnits: "W", energyBalanceRelativeError: 0
      } as ResultSummary
    });
    expect(thermal).toContain('<section class="result-part outdated"');
  });
});

describe("safety factor basis in the panels (plan 036 R3.4)", () => {
  const inMaterial = { materialAssignments: [{ id: "assign-al", materialId: "mat-aluminum-6061", selectionRef: "selection-top", parameters: {}, status: "complete" as const }] };
  const solved: ResultSummary = {
    ...resultSummary, maxStress: 142, safetyFactor: 1.8, maxDisplacement: 0.184, reactionForce: 500,
    provenance: { kind: "opencae_core_fea", solver: "opencae-core-sparse-tet", meshSource: "actual_volume_mesh", resultSource: "computed", units: "mm-N-s-MPa" }
  };
  const dynamicStudy = StudySchema.parse({ ...study, ...inMaterial, type: "dynamic_structural", solverSettings: {} });
  const overTime: ResultSummary = {
    ...solved,
    transient: { analysisType: "dynamic_structural", integrationMethod: "newmark_average_acceleration", startTime: 0, endTime: 0.1, timeStep: 0.005, outputInterval: 0.005, dampingRatio: 0.02, frameCount: 21, peakDisplacementTimeSeconds: 0.1, peakDisplacement: 0.184 }
  };
  const answerOverTime = (asked: Study) => studyAnswerOf({ project, displayModel, study: asked, result: { summary: overTime, runId: "run", fields: [], variants: [], variantRefs: [], activeVariantId: "", outdatedBy: null } });

  test("states the yield basis in the figures and explains why ultimate is unavailable", () => {
    const basis = resolveSafetyFactorBasis({ study: dynamicStudy, unitSystem: "SI" });
    const html = renderPanel("results", { study: dynamicStudy, resultSummary: overTime, safetyFactorBasis: basis, onSafetyFactorBasisChange: vi.fn() });
    expect(html).toContain("Yield strength over von Mises stress");
    expect(html).toMatch(/Safety factor, at least 2<.*<td>1\.8<\/td>/);
    // It is chosen where the factor is asked for.
    expect(html).not.toContain("Safety factor basis");
    const goal = renderPanel("goal", { study: dynamicStudy, resultSummary: overTime, safetyFactorBasis: basis, onSafetyFactorBasisChange: vi.fn() });
    expect(goal).toContain("Safety factor basis");
    expect(goal).toMatch(/<option value="ultimate" disabled="">Ultimate strength \(unavailable\)<\/option>/);
    expect(goal).toContain("Aluminum 6061 has no ultimate strength listed");
  });

  test("a static study chooses it beside its goal, and its answer is on that basis", () => {
    const allowableStudy = { ...study, ...inMaterial, safetyFactorBasis: { strength: "allowable" as const, allowableStress: 138e6 } } as Study;
    const basis = resolveSafetyFactorBasis({ study: allowableStudy, unitSystem: "SI" });
    const goal = renderPanel("goal", { study: allowableStudy, safetyFactorBasis: basis, onSafetyFactorBasisChange: vi.fn() });
    expect(goal).toContain("Safety factor basis");
    expect(goal).toMatch(/value="138"[^>]*\/><span[^>]*>MPa<\/span>/);
    // 138 of 60 MPa, not the 276 of yield.
    const html = renderPanel("results", { study: allowableStudy, resultSummary: solvedSummary({ rest: 60 }), safetyFactorBasis: basis });
    expect(html).toContain("<td>2.3</td>");
    expect(html).not.toContain("Safety factor basis");
  });

  test("an allowable basis shows its value in the project stress unit, and the goal is held against it", () => {
    for (const unitSystem of ["SI", "US"] as const) {
      const allowableStudy = { ...dynamicStudy, safetyFactorBasis: { strength: "allowable" as const, allowableStress: 138e6 } } as Study;
      const basis = resolveSafetyFactorBasis({ study: allowableStudy, unitSystem });
      const shown = {
        project: { ...project, unitSystem },
        study: allowableStudy,
        answer: answerOverTime(allowableStudy),
        resultSummary: rebaseSafetyFactorSummary(overTime, basis.factor),
        safetyFactorBasis: basis,
        onSafetyFactorBasisChange: vi.fn()
      };
      const html = renderPanel("results", shown);
      expect(html).toMatch(/Safety factor, at least 2<.*<td>0\.9<\/td>/);
      expect(html).toContain(unitSystem === "SI" ? "Allowable stress (138 MPa) over von Mises stress" : "Allowable stress (20.02 ksi) over von Mises stress");
      expect(renderPanel("goal", shown)).toMatch(unitSystem === "SI" ? /value="138"[^>]*\/><span[^>]*>MPa<\/span>/ : /value="20.0152"[^>]*\/><span[^>]*>ksi<\/span>/);
    }
  });

  test("without a basis (older embeddings) the panel keeps the solver's yield wording", () => {
    const html = renderPanel("results", { study: dynamicStudy, resultSummary: overTime });
    expect(html).toContain("Yield strength over von Mises stress");
    expect(html).not.toContain("Divide by");
  });
});

describe("results of the newer analyses", () => {
  const results = (type: Study["type"], resultSummary: ResultSummary) =>
    renderPanel("results", { study: StudySchema.parse({ ...study, type, solverSettings: {} }), resultSummary, resultFields: [] });

  test("buckling has the figures under the applied load beside its table, and no strength verdict or load capacity", () => {
    const html = results("linear_buckling", bucklingSummary);
    expect(html).toMatch(/Highest stress under the applied load<\/span><strong>60 MPa/);
    expect(html).toContain("so it buckles earlier");
    expect(html).not.toContain("Safety factor");
    expect(html).not.toMatch(/\bHz\b/);
    expect(html).not.toContain("Load multiplier");
  });

  test("a nonlinear static result shows its yielding, and leaves the contacts to their table", () => {
    const html = results("static_stress", nonlinearSummary);
    expect(html).toContain("Yielded elements");
    expect(html).not.toContain("Highest pressure");
  });
});
