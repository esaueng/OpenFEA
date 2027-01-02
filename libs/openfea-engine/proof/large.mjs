// How long large solves take, for the table in the README. Not a part of the proof in CI.
import { hash } from "./cases.mjs";
import { createMesher, createSolver, estimateSolve } from "@openfea/engine";

const SIZES = [["rounded-block", 110_000], ["rounded-block", 241_578]];

export async function measure(files) {
  const mesher = await createMesher(files.mesher);
  const solver = await createSolver(files.solver);
  const rows = [];
  for (const [name, unknowns] of SIZES) {
    const body = files.bodies.find((candidate) => candidate.name === name);
    const arena = await files.arena(name);
    // Rounded, because the last digit of a cube root depends on the browser, and another size is another mesh.
    const root = (value) => Number(Math.cbrt(value).toPrecision(6));
    let sizeMm = root(body.volume / 4000);
    let mesh = mesher.mesh({ arena, unit: body.units }, { sizeMm, maxNodes: 300_000 });
    for (let turn = 0; turn < 6 && Math.abs(mesh.nodesMm.length / unknowns - 1) > 0.01; turn += 1) {
      sizeMm = Number((sizeMm * root(mesh.nodesMm.length / unknowns)).toPrecision(6));
      mesh = mesher.mesh({ arena, unit: body.units }, { sizeMm, maxNodes: 300_000 });
    }
    const flat = body.faces.flatMap(({ type }, face) => (type === "plane" ? [face] : []));
    const phases = {};
    const start = performance.now();
    const result = solver.solve(mesh, {
      type: "static",
      material: { youngsModulusMPa: 200_000, poissonsRatio: 0.29, yieldStrengthMPa: 250 },
      supports: [{ type: "fixed", faces: [flat[0]] }],
      loads: [{ type: "force", faces: [flat[1]], forceN: [1000, 300, 200] }]
    }, { onProgress: ({ phase }) => (phases[phase] = (performance.now() - start) / 1000) });
    rows.push({ name, sizeMm, unknowns: mesh.nodesMm.length, elements: mesh.elements.length / 10, seconds: (performance.now() - start) / 1000, phases, estimateBytes: estimateSolve(mesh).memoryBytes, mesh: await hash(mesh.nodesMm, mesh.elements), result: await hash(result.displacementMm, result.stressMPa), processBytes: globalThis.process?.resourceUsage().maxRSS * 1024 });
  }
  return rows;
}
