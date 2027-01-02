// Plan 036 R2.2: a local size on the bore of a STEP part. The browser proof
// (localSizingProof.ts, ?meshProof=localsizing) runs here with our own mesher,
// so `pnpm test` exercises it before the headless-Chrome run. Gmsh, which the
// estimate was fitted to, is the reference.
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import * as intake from "@openfea/mesh-intake";
import { parseGmshMeshToCoreVolumeMesh } from "@openfea/mesh-intake";
import { meshStepToMshV2 } from "@openfea/mesh-intake/gmsh";
import { BROWSER_SOLVE_LIMITS } from "@openfea/solve-pipeline/limits";
import { buildStepFaceRegistry, type StepFaceRegistry } from "../stepFaces";
import { meshLocalSizeForFace, planMeshLocalSizing } from "../meshLocalSizing";
import { loadCadReaderFromDisk } from "../testing/cadReader";
import { localSizingProofFaults, runLocalSizingProof, type LocalSizingProof } from "./localSizingProof";
import { meshWithOwnMesher } from "./ownMesher";

const fixtureUrl = new URL("../../../../libs/openfea-mesh-intake/fixtures/box-with-bore.step", import.meta.url);
/** The sizes of the browser proof, and the band that the estimate keeps for Gmsh. */
const GLOBAL_MM = 6;
const LOCAL_MM = 1.5;
const ESTIMATE_BAND = { min: 0.7, max: 1.3 };

describe("local sizing on a STEP bore wall", () => {
  let stepText: string;
  let registry: StepFaceRegistry;

  beforeAll(async () => {
    stepText = readFileSync(fixtureUrl, "utf8");
    const { default: occtimportjs } = await import("occt-import-js");
    const occt = await occtimportjs();
    const imported = occt.ReadStepFile(new TextEncoder().encode(stepText), null);
    registry = buildStepFaceRegistry(imported.meshes ?? []);
  }, 120_000);

  it("makes the bore finer and nothing far from it, with our own mesher", { timeout: 120_000 }, async () => {
    const reader = await loadCadReaderFromDisk();
    const made: Awaited<ReturnType<Parameters<typeof runLocalSizingProof>[1]>>[] = [];
    const result = await runLocalSizingProof(registry, async (payload) => {
      const meshed = meshWithOwnMesher(intake, reader, { ...payload, stepContent: new TextEncoder().encode(stepText).buffer }, () => {});
      made.push({ ...meshed, mesher: "openfea" });
      return made.at(-1)!;
    });
    if (!result.ok) throw new Error(result.error);
    console.log("[local size proof]", JSON.stringify(result));
    expect(localSizingProofFaults(result)).toEqual([]);

    const wrong: Array<[Partial<LocalSizingProof>, RegExp]> = [
      [{ mesher: "gmsh" }, /^the mesh is by gmsh/],
      [{ uniformMesher: "gmsh" }, /^the mesh without the finer face is by gmsh/],
      [{ appliedCount: 0, unmatchedCount: 1 }, /0 sizes reached the mesh/],
      [{ preflightStatus: "block" }, /the estimate says block/],
      [{ localElementCount: 1.5 * result.uniformElementCount }, /elements with the finer face/],
      // The size got lost, or everything is as fine as the bore.
      [{ boreEdgeMm: result.globalSizeMm }, /the elements on the bore/],
      [{ farEdgeMm: { ...result.farEdgeMm, local: result.localSizeMm } }, /the elements on the ends/],
      [{ invertedElementCount: 1 }, /inverted/],
      [{ addedNodesRatio: 2 }, /times the nodes/],
      [{ addedNodesRatio: 0.5 }, /times the nodes/]
    ];
    for (const [change, fault] of wrong) expect(localSizingProofFaults({ ...result, ...change })).toEqual([expect.stringMatching(fault)]);

    // Gmsh made either of the two meshes, and the numbers are all as they should be.
    for (const byGmsh of [0, 1]) {
      const meshes = made.map((meshed, index) => (index === byGmsh ? { ...meshed, mesher: "gmsh" as const } : meshed));
      const mixed = await runLocalSizingProof(registry, async () => meshes.shift()!);
      if (!mixed.ok) throw new Error(mixed.error);
      expect(localSizingProofFaults(mixed)).toEqual([expect.stringMatching(/by gmsh, not by our own mesher/)]);
    }
  });

  it("resolves the rule, passes the preflight, reaches gmsh and refines the bore", { timeout: 300_000 }, async () => {
    const bore = registry.faces.find((face) => face.cylinder?.interior)!;
    expect(bore).toBeDefined();
    const plan = planMeshLocalSizing({
      rules: [meshLocalSizeForFace({ id: bore.faceId, label: "Bore wall" }, LOCAL_MM, registry, "local-size-proof")],
      registry,
      globalSizeMm: GLOBAL_MM,
      elementOrder: 2,
      maxDofs: BROWSER_SOLVE_LIMITS.maxDofs
    })!;
    expect(plan.unresolved).toEqual([]);
    expect(plan.preflight.status).toBe("ok");
    const uniform = await meshStepToMshV2(stepText, { elementOrder: 2, meshSizeMm: GLOBAL_MM });
    const local = await meshStepToMshV2(stepText, { elementOrder: 2, meshSizeMm: GLOBAL_MM, localSizing: plan.targets });
    expect(uniform.localSizing).toBeUndefined();
    expect(local.localSizing?.applied).toEqual([expect.objectContaining({ faceId: bore.faceId, size: LOCAL_MM, mode: "exact" })]);
    expect(local.localSizing?.unmatched).toEqual([]);
    const uniformArtifact = parseGmshMeshToCoreVolumeMesh(uniform.msh, { units: "mm" });
    const localArtifact = parseGmshMeshToCoreVolumeMesh(local.msh, { units: "mm" });
    expect(localArtifact.metadata.elementCount).toBeGreaterThan(1.5 * uniformArtifact.metadata.elementCount);
    expect(localArtifact.metadata.meshQuality.invertedElementCount).toBe(0);
    const ratio = plan.estimate.elements / localArtifact.metadata.elementCount;
    console.log(`[R2.2 bore] uniform=${uniformArtifact.metadata.elementCount} local=${localArtifact.metadata.elementCount} estimate=${plan.estimate.elements} ratio=${ratio.toFixed(3)} dofs=${localArtifact.metadata.nodeCount * 3} estDofs=${plan.preflight.estimatedDofs}`);
    expect(ratio).toBeGreaterThan(ESTIMATE_BAND.min);
    expect(ratio).toBeLessThan(ESTIMATE_BAND.max);
  });

  it("combines with the elements a preset puts around curved faces", { timeout: 300_000 }, async () => {
    const bore = registry.faces.find((face) => face.cylinder?.interior)!;
    const curvatureSegments = 12;
    const plan = planMeshLocalSizing({
      rules: [meshLocalSizeForFace({ id: bore.faceId }, LOCAL_MM, registry)],
      registry,
      globalSizeMm: GLOBAL_MM,
      curvatureSegments,
      elementOrder: 2,
      maxDofs: BROWSER_SOLVE_LIMITS.maxDofs
    })!;
    const meshed = await meshStepToMshV2(stepText, { elementOrder: 2, meshSizeMm: GLOBAL_MM, curvatureSegments, localSizing: plan.targets });
    const { surfaceFacets, surfaceSets, metadata } = parseGmshMeshToCoreVolumeMesh(meshed.msh, { units: "mm" });
    const { surfaceTags } = meshed.localSizing!.applied[0]!;
    const facets = surfaceSets.filter((set) => surfaceTags.some((tag) => set.name === `surface_${tag}`)).flatMap((set) => set.facets);
    // Equilateral triangles of the typed size cover the bore.
    const boreArea = facets.reduce((sum, facet) => sum + surfaceFacets[facet]!.area!, 0) * 1e6;
    expect(Math.sqrt(boreArea / facets.length / (Math.sqrt(3) / 4))).toBeCloseTo(LOCAL_MM, 0);
    expect(metadata.meshQuality.invertedElementCount).toBe(0);
    expect(plan.estimate.elements / metadata.elementCount).toBeGreaterThan(ESTIMATE_BAND.min);
    expect(plan.estimate.elements / metadata.elementCount).toBeLessThan(ESTIMATE_BAND.max);
  });

  it("blocks an over-limit refinement in the preflight, before any gmsh session", () => {
    const bore = registry.faces.find((face) => face.cylinder?.interior)!;
    const plan = planMeshLocalSizing({
      rules: [meshLocalSizeForFace({ id: bore.faceId }, 0.5, registry)],
      registry,
      globalSizeMm: GLOBAL_MM,
      elementOrder: 2,
      maxDofs: 5_000
    })!;
    expect(plan.preflight.status).toBe("block");
    expect(plan.preflight.message).toMatch(/far more than the 1,666 that can be solved here/);
  });
});
