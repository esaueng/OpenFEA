import { renderToStaticMarkup } from "react-dom/server";
import type { DisplayModel, MeshConvergenceRecord, Project, Study } from "@openfea/schema";
import { describe, expect, test, vi } from "vitest";
import { MeshPanel } from "./MeshPanel";
import type { RightPanelProps } from "./RightPanelProps";

const imperialProject: Project = {
  id: "project-us",
  name: "Imperial bracket",
  schemaVersion: "0.1.0",
  unitSystem: "US",
  geometryFiles: [],
  studies: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z"
};
const metricProject: Project = { ...imperialProject, id: "project-si", unitSystem: "SI" };
const face = { id: "step-face-1", label: "+Z planar face F1 (645 mm²)", area: 645.16 };
const displayModel: DisplayModel = {
  id: "display-uploaded",
  name: "bracket.step",
  bodyCount: 1,
  faces: [face, { id: "step-face-2", label: "-Z planar face F2 (1,290 mm²)", area: 1290.32 }, { id: "step-face-3", label: "Cylindrical hole wall F3 (1,935 mm²)", area: 1935.48 }]
    .map((shape, x) => ({ ...shape, color: "#8b949e", center: [x, 0, 0], normal: [0, 0, 1], stressValue: 0, surfaceType: "planar" }))
};
const study: Study = {
  id: "study-us",
  projectId: imperialProject.id,
  name: "Static Stress",
  type: "static_stress",
  geometryScope: [{ bodyId: "body-uploaded", entityType: "body", entityId: "body-uploaded", label: "Body" }],
  materialAssignments: [],
  namedSelections: [{
    id: "selection-step-face-1",
    name: face.label,
    entityType: "face",
    geometryRefs: [{ bodyId: "body-uploaded", entityType: "face", entityId: face.id, label: face.label }],
    fingerprint: face.id
  }],
  contacts: [],
  constraints: [],
  loads: [],
  meshSettings: { preset: "medium", status: "not_started" },
  solverSettings: {},
  validation: [],
  runs: []
};

const renderMesh = (overrides: Partial<RightPanelProps> = {}) => renderToStaticMarkup(
  <MeshPanel {...{ project: imperialProject, displayModel, study, selectedFace: null, meshShown: false, onShowMesh: vi.fn(), onGenerateMesh: vi.fn(), onCancelMesh: vi.fn(), entryCursor: null, onEntryCursorTaken: vi.fn(), ...overrides } as RightPanelProps} />
);

describe("in the units of the project", () => {
  test("mesh element sizes and convergence rungs read in project units", () => {
    expect(renderMesh()).toContain("target element size 0.295 in");
    expect(renderMesh()).not.toContain("element size 7.5 mm");
    expect(renderMesh({ project: metricProject })).toContain("target element size 7.5 mm");

    const meshed: Study = {
      ...study,
      meshSettings: { preset: "medium", status: "complete", summary: { nodes: 10, elements: 4, warnings: [], density: { requestedMeshSizeMm: 25.4, actualMeshSizeMm: 12.7 } } as Study["meshSettings"]["summary"] }
    };
    const meshedHtml = renderMesh({ study: meshed });
    expect(meshedHtml).toContain("1 in");
    expect(meshedHtml).toContain("0.5 in");

    const convergenceHtml = renderMesh({ project: { ...imperialProject, convergenceRecords: [convergenceRecord()] }, study: convergenceStudy() });
    expect(convergenceHtml).toContain("elements · 1.000 in");
    expect(convergenceHtml).toContain("1.000 in · 1.000 ksi");
    expect(convergenceHtml).not.toContain(" mm<");
  });

  test("a rung missing counts shows the app's -- placeholder, not an em dash", () => {
    const record = convergenceRecord();
    const sparse: MeshConvergenceRecord = { ...record, rungs: [{ ...record.rungs[0]!, totalDofs: undefined, freeDofs: undefined, actualNodeCount: undefined, actualMeshSizeMm: undefined }, record.rungs[1]!] };
    const html = renderMesh({ project: { ...imperialProject, convergenceRecords: [sparse] }, study: convergenceStudy() });
    expect(html).toContain("-- total · -- free DOF");
    expect(html).toContain("-- nodes · 300 elements · --");
    expect(html).not.toContain("—");
  });
});

describe("mesh convergence controls", () => {
  test("offers a stop action while the ladder runs", () => {
    const html = renderMesh({ project: metricProject, study: convergenceStudy(), onRunMeshConvergence: vi.fn(), onCancelMeshConvergence: vi.fn(), convergenceBusy: true });
    expect(html).toMatch(/<button class="secondary wide" type="button" aria-label="Stop mesh-convergence study">[\s\S]*?Stop convergence<\/button>/);
    expect(html).not.toContain("Running convergence…");
    // Without a cancel handler the busy state stays a disabled label, as before.
    expect(renderMesh({ project: metricProject, study: convergenceStudy(), onRunMeshConvergence: vi.fn(), convergenceBusy: true })).toContain("Running convergence…");
  });

  test("draws the two chart series with distinct dash and marker shapes plus a legend", () => {
    const html = renderMesh({ project: { ...metricProject, convergenceRecords: [convergenceRecord()] }, study: convergenceStudy() });
    expect(html).toMatch(/<polyline[^>]*class="chart-stress"[^>]*stroke-dasharray="5 3"/);
    expect(html).not.toMatch(/<polyline[^>]*class="chart-displacement"[^>]*stroke-dasharray/);
    expect(html.match(/data-marker="circle"/g)).toHaveLength(3); // two rungs + legend
    expect(html.match(/data-marker="square"/g)).toHaveLength(3);
    expect(html).toContain('class="chart-legend"');
    expect(html).toContain("Displacement: solid line, round markers. Stress: dashed line, square markers.");
  });
});

function convergenceStudy(): Study {
  return {
    ...study,
    loads: [{ id: "load-1", type: "force", selectionRef: "selection-step-face-1", parameters: { value: 10, units: "N", direction: [0, 0, -1], applicationPoint: [0, 0, 0] }, status: "complete" }],
    loadCases: [{ id: "case-default", name: "Default", enabled: true, loadIds: ["load-1"] }],
    loadCombinations: []
  } satisfies Study;
}

function convergenceRecord(): MeshConvergenceRecord {
  const rung = {
    status: "complete" as const,
    actualNodeCount: 100,
    actualElementCount: 300,
    freeDofs: 270,
    actualMeshSizeMm: 25.4,
    rawElementPeakVonMises: 6.894757293168361,
    stressUnits: "MPa",
    probeDisplacement: 25.4,
    displacementUnits: "mm"
  };
  return {
    id: "convergence-1",
    studyId: study.id,
    caseId: "case-default",
    createdAt: "2026-07-14T12:00:00.000Z",
    completedAt: "2026-07-14T12:01:00.000Z",
    probe: { point: [0, 0, 0], source: "primary_load" },
    classification: "inconclusive",
    rungs: [
      { ...rung, requestedPreset: "coarse", totalDofs: 300 },
      { ...rung, requestedPreset: "medium", totalDofs: 600 }
    ]
  };
}
