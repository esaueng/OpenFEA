import { describe, expect, test } from "vitest";
import type { ResultVolumeMesh, ResultVolumeState } from "@openfea/schema";
import { buildAutosavedWorkspace } from "./appPersistence";
import { openLocalProjectPayload } from "./localProjectFactory";
import { buildLocalProjectFile, type LocalResultBundle } from "./projectFile";
import { withoutVolume } from "./resultVolume";
import { MAX_FILE_VOLUME_BYTES, withFileVolume, withReadVolume } from "./resultVolumeFile";
import { projectFileBlob } from "./state/projectActions";
import { workspaceUiSnapshot } from "./state/projectRecord";
import { sampleProject, staticResults } from "./state/testSupport";
import { initialWorkspaceState } from "./state/workspaceState";

const NODES = 20_000;
const volumeMesh: ResultVolumeMesh = {
  nodePositions: Float32Array.from({ length: NODES * 3 }, (_, index) => index / 7),
  connectivity: Uint32Array.from({ length: 400 }, (_, index) => (index * 37) % NODES),
  nodesPerElement: 4,
  yieldStrengths: new Float32Array(NODES).fill(276)
};
const stateWith = (value: number): ResultVolumeState => ({
  displacement: Float32Array.from({ length: NODES * 3 }, (_, index) => value * Math.sin(index)),
  fields: [{ type: "stress", component: "von_mises", units: "MPa", values: Float32Array.from({ length: NODES }, (_, index) => value + index / 3) }]
});

const single = (): LocalResultBundle => ({ ...staticResults("run-1"), volumeMesh, volumeStates: [stateWith(1)] });

function severalCases(): LocalResultBundle {
  const { summary, fields } = staticResults("run-1");
  const variants = ["down", "side"].map((caseId, index) => ({ id: `case:${caseId}`, name: caseId, kind: "case" as const, caseId, summary, fields, volumeStates: [stateWith(index + 1)] }));
  return { ...staticResults("run-1"), activeVariantId: "case:side", variants, volumeMesh, volumeStates: variants[1]!.volumeStates } as LocalResultBundle;
}

/** What the next session gets from a file that held `bundle`. */
async function reopened(bundle: LocalResultBundle, volumes: "omit" | "include" = "include") {
  const { project, displayModel } = await sampleProject();
  const text = JSON.stringify(buildLocalProjectFile(project, displayModel, undefined, bundle, { volumes }));
  return { text, results: openLocalProjectPayload(JSON.parse(text)).results! };
}

describe("values inside the part in a project file", () => {
  test("come back exactly, for a result without load cases", async () => {
    const { results } = await reopened(single());
    expect(results.volumeMesh).toEqual(volumeMesh);
    expect(results.volumeStates).toEqual([stateWith(1)]);
    expect(results).not.toHaveProperty("volume");
  });

  test("come back for each load case, with the shown one in place", async () => {
    const { results } = await reopened(severalCases());
    expect(results.variants!.map((variant) => variant.volumeStates)).toEqual([[stateWith(1)], [stateWith(2)]]);
    expect(results.volumeStates).toEqual([stateWith(2)]);
  });

  test("are left out unless asked for, and never written as number lists", async () => {
    const { text, results } = await reopened(severalCases(), "omit");
    expect(text).not.toContain("volumeStates");
    expect(text).not.toContain("nodePositions");
    expect(results.volumeMesh).toBeUndefined();
    expect(results.fields).toHaveLength(2);
  });

  test("are not in the encrypted copy or the saved workspace", async () => {
    const { project, displayModel } = await sampleProject();
    const workspace = buildAutosavedWorkspace({ project, displayModel, results: single(), ui: workspaceUiSnapshot(initialWorkspaceState()) });
    expect(workspace.projectFile.results?.fields).toHaveLength(2);
    expect(JSON.stringify(workspace)).not.toMatch(/volumeMesh|nodePositions/);
  });

  test("are left out when they are too large, and the rest of the result stays", () => {
    expect(withFileVolume(single(), 1000)).toEqual(withoutVolume(single()));
    expect(withFileVolume(single(), MAX_FILE_VOLUME_BYTES).volume).toBeDefined();
  });

  test("go before the results do when the file would be too large to open", async () => {
    const { project, displayModel } = await sampleProject();
    const file = buildLocalProjectFile(project, displayModel, undefined, single(), { volumes: "include" });
    const bare = JSON.stringify(buildLocalProjectFile(project, displayModel, undefined, single())).length;
    expect(projectFileBlob(file, Number.MAX_SAFE_INTEGER)).toMatchObject({ resultsIncluded: true, volumeCount: 1 });
    expect(projectFileBlob(file, bare + 1000)).toMatchObject({ resultsIncluded: true, volumeCount: 0 });
    expect(projectFileBlob(file, 100)).toMatchObject({ resultsIncluded: false, volumeCount: 0 });
  });

  test("that do not fit their mesh are dropped, and the result still opens", () => {
    const { volume, ...bare } = withFileVolume(single());
    for (const broken of [
      { ...volume!, version: 2 },
      { ...volume!, nodesPerElement: 8 },
      { ...volume!, nodePositions: "not base64!" },
      { ...volume!, connectivity: btoa("\xff\xff\xff\xff".repeat(4)) },
      { ...volume!, states: [{ fields: [{ type: "stress", units: "MPa", values: btoa("short!!!") }] }] },
      { ...volume!, states: [{}] },
      "nothing"
    ]) expect(withReadVolume(bare, broken)).toEqual(bare);
  });
});
