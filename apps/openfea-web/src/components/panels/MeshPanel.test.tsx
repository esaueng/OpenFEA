import { renderToStaticMarkup } from "react-dom/server";
import type { DisplayModel, Project, Study } from "@openfea/schema";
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
  test("mesh element sizes read in project units", () => {
    expect(renderMesh()).toContain("target element size 0.27 in");
    expect(renderMesh()).not.toContain("element size 6.87 mm");
    expect(renderMesh({ project: metricProject })).toContain("target element size 6.87 mm");

    const meshed: Study = {
      ...study,
      meshSettings: { preset: "medium", status: "complete", summary: { nodes: 10, elements: 4, warnings: [], density: { requestedMeshSizeMm: 25.4, actualMeshSizeMm: 12.7 } } as Study["meshSettings"]["summary"] }
    };
    const meshedHtml = renderMesh({ study: meshed });
    expect(meshedHtml).toContain("1 in");
    expect(meshedHtml).toContain("0.5 in");
  });
});

test("a mesh that cannot be made yet is no mistake: the button waits, and says for what", () => {
  const html = renderMesh({ meshObstacle: "Missing before it can be meshed: hold the part." });
  expect(html).toMatch(/<button class="outline-action wide" type="button" disabled="" aria-describedby="([^"]+)">(?:(?!<\/button>).)*Generate mesh<\/button><p id="\1"[^>]*>Missing before it can be meshed: hold the part\.<\/p>/);
  expect(html).not.toContain("role=\"alert\"");
  expect(renderMesh()).toMatch(/<button class="outline-action wide" type="button">/);
});
