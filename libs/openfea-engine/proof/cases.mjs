// The proof of the package, through nothing but its public API. It runs in an
// empty project that has the packed package installed, in Node and in a worker
// of a browser, so it uses only what both have.
import { createMesher, createSolver, EngineError, engineInfo, estimateSolve, transferables } from "@openfea/engine";

const STEEL = { youngsModulusMPa: 200_000, poissonsRatio: 0.29, yieldStrengthMPa: 250 };
const MM = { mm: 1, cm: 10, m: 1000, inch: 25.4 };

function ensure(holds, what) {
  if (!holds) throw new Error(what);
}

const near = (value, reference, share) => Math.abs(value - reference) <= share * Math.abs(reference);
const length = (vector) => Math.hypot(...vector);

export async function hash(...arrays) {
  const bytes = new Uint8Array(arrays.reduce((sum, { byteLength }) => sum + byteLength, 0));
  let at = 0;
  for (const { buffer, byteOffset, byteLength } of arrays) {
    bytes.set(new Uint8Array(buffer, byteOffset, byteLength), at);
    at += byteLength;
  }
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const meshHash = ({ nodesMm, elements, triangles, triangleFaces }) => hash(nodesMm, elements, triangles, triangleFaces);

const pointOf = (nodes, node) => [nodes[3 * node], nodes[3 * node + 1], nodes[3 * node + 2]];

/** Area and centre of each face, from flat triangles: of a mesh its four to each of its own, as in a result. */
function facesOf({ nodesMm, triangles, triangleFaces }, faceCount) {
  const faces = Array.from({ length: faceCount }, () => ({ area: 0, moment: [0, 0, 0] }));
  const add = (face, nodes) => {
    const [a, b, c] = nodes.map((node) => pointOf(nodesMm, node));
    const [u, v] = [b, c].map((point) => point.map((value, axis) => value - a[axis]));
    const area = length([u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]) / 2;
    faces[face].area += area;
    for (let axis = 0; axis < 3; axis += 1) faces[face].moment[axis] += (area * (a[axis] + b[axis] + c[axis])) / 3;
  };
  const perTriangle = triangles.length / triangleFaces.length;
  triangleFaces.forEach((face, triangle) => {
    const nodes = triangles.subarray(perTriangle * triangle, perTriangle * (triangle + 1));
    if (perTriangle === 3) add(face, [...nodes]);
    else for (const corners of [[0, 3, 5], [3, 1, 4], [5, 4, 2], [3, 4, 5]]) add(face, corners.map((corner) => nodes[corner]));
  });
  return faces.map(({ area, moment }) => ({ area, center: moment.map((value) => value / area) }));
}

/**
 * Each face of the mesh is where the kernel has the face with its number. The
 * centres in the list come from coarse triangles for display, and so do those
 * here, so both are a little off on curved faces.
 */
export function checkFaces(shape, body, share = 0.04) {
  const unit = MM[body.units];
  facesOf(shape, body.faces.length).forEach(({ area, center }, face) => {
    const expected = body.faces[face];
    const size = Math.sqrt(expected.area) * unit;
    ensure(near(area, expected.area * unit ** 2, share), `${body.name}: face ${face} has ${area} mm² instead of ${expected.area * unit ** 2}`);
    ensure(length(center.map((value, axis) => value - expected.center[axis] * unit)) < share * size, `${body.name}: face ${face} is at ${center} mm instead of ${expected.center.map((value) => value * unit)}`);
  });
}

function checkResult(mesh, result) {
  const nodes = result.surface.meshNodes.length;
  ensure(result.engine === engineInfo.id, "the result does not carry the id");
  ensure(result.surface.nodesMm.length === 3 * nodes && result.displacementMm.length === 3 * nodes && result.stressMPa.length === 6 * nodes && result.vonMisesMPa.length === nodes && result.safetyFactor.length === nodes, "the arrays do not fit each other");
  for (const name of ["displacementMm", "stressMPa", "vonMisesMPa", "safetyFactor"]) ensure(result[name].every(Number.isFinite), `${name} is not a number everywhere`);
  const { stretched, ...numbers } = result.summary;
  ensure(!JSON.stringify(numbers, (key, value) => (key === "face" && value === null ? -1 : value)).includes("null"), "a number of the summary does not survive JSON");
  result.surface.meshNodes.forEach((node, at) => ensure(pointOf(mesh.nodesMm, node).every((value, axis) => value === result.surface.nodesMm[3 * at + axis]), "a node of the surface is not that of the mesh"));
  const [meshed, drawn] = [facesOf(mesh, mesh.faceCount), facesOf(result.surface, mesh.faceCount)];
  meshed.forEach(({ area }, face) => ensure(near(drawn[face].area, area, 1e-9), `face ${face} of the result is not that of the mesh`));
}

const balance = ({ appliedForceN, reactionForceN }) => length(appliedForceN.map((value, axis) => value + reactionForceN[axis]));

/**
 * The stress along x at the two sides of the hole, over the stress of the net
 * section. The published factor is for a plate without a thickness, so the
 * stress is the mean across it: along the line where the wall of the hole
 * crosses the middle of the plate. The app reads its own case in the same way.
 */
function stressFactor({ surface, stressMPa }, { bore, middle, net }, thickness) {
  let [sum, line] = [0, 0];
  surface.triangleFaces.forEach((face, triangle) => {
    if (face !== bore) return;
    const corners = [...surface.triangles.subarray(3 * triangle, 3 * triangle + 3)].map((node) => ({ at: pointOf(surface.nodesMm, node), stress: stressMPa[6 * node] }));
    const crossings = corners.flatMap((from, at) => {
      const to = corners[(at + 1) % 3];
      const share = (middle - from.at[0]) / (to.at[0] - from.at[0]);
      // A corner on the line counts for the edge that starts there.
      return share >= 0 && share < 1 ? [{ z: from.at[2] + share * (to.at[2] - from.at[2]), stress: from.stress + share * (to.stress - from.stress) }] : [];
    });
    if (crossings.length !== 2) return;
    const part = Math.abs(crossings[0].z - crossings[1].z);
    sum += (part * (crossings[0].stress + crossings[1].stress)) / 2;
    line += part;
  });
  ensure(near(line, 2 * thickness, 0.01), `the stress at the hole was read along ${line} mm`);
  return sum / line / net;
}

const force = (face, forceN) => ({ type: "force", faces: [face], forceN });
const fixed = (face, directions) => ({ type: "fixed", faces: [face], ...(directions ? { directions } : {}) });
const studyOf = (supports, loads, material = STEEL) => ({ type: "static", material, supports, loads });

/**
 * `files.mesher` and `files.solver` are the two WebAssembly files, and
 * `files.arena(name)` and `files.bodies` are from the qualification list.
 * Returns what was measured, and throws at the first thing that is wrong.
 */
export async function prove(files, log = () => {}) {
  const mesher = await createMesher(files.mesher);
  const solver = await createSolver(await WebAssembly.compile(files.solver));
  const bodyNamed = (name) => files.bodies.find((body) => body.name === name);
  const meshOf = async (name, options) => mesher.mesh({ arena: await files.arena(name), unit: bodyNamed(name).units }, options);
  const measured = { id: engineInfo.id, version: engineInfo.version, hashes: {} };

  // -------------------------------------------------- The same beam in four units
  const [E, side, span, load] = [STEEL.youngsModulusMPa, 20, 200, 1000];
  const inertia = side ** 4 / 12;
  const theory = (load * span ** 3) / (3 * E * inertia) + (load * span) / ((5 / 6) * (E / (2 * (1 + STEEL.poissonsRatio))) * side ** 2);
  const beam = studyOf([fixed(4)], [force(5, [0, 0, -load])]);
  const tips = {};
  let first;
  for (const unit of ["mm", "cm", "m", "inch"]) {
    const mesh = await meshOf(`beam-${unit}`, { sizeMm: 10 });
    checkFaces(mesh, bodyNamed(`beam-${unit}`));
    const phases = [];
    const result = solver.solve(mesh, beam, { onProgress: ({ phase, done }) => phases.push([phase, done]) });
    checkResult(mesh, result);
    ensure(["assemble", "solve", "recover"].every((phase) => phases.some(([name, done]) => name === phase && done === 1)), "a phase did not tell that it is done");
    ensure(phases.every(([, done]) => done >= 0 && done <= 1), "progress is out of range");
    ensure(balance(result.summary) < 1e-6 * load && near(result.summary.reactionForceN[2], load, 1e-6), `the reaction is ${result.summary.reactionForceN}`);
    ensure(result.summary.maxDisplacementMm.face === 5 || result.surface.triangleFaces.includes(5), "the tip is not at the loaded end");
    tips[unit] = result.summary.maxDisplacementMm.value;
    ensure(near(tips[unit], theory, 0.03), `the tip moves ${tips[unit]} mm, and theory says ${theory}`);
    ensure(near(tips[unit], tips.mm, 0.001), `in ${unit} the tip moves ${tips[unit]} mm, and in mm ${tips.mm}`);
    if (unit === "mm") first = { mesh, result };
    measured.hashes[`beam-${unit}`] = await meshHash(mesh);
  }
  measured.beam = { theory, tips };
  log(`beam: theory ${theory.toFixed(4)} mm, tips ${Object.entries(tips).map(([unit, tip]) => `${unit} ${tip.toFixed(4)}`).join(", ")}`);

  // The same once more gives the same bytes, also with a mesh that was copied.
  const again = solver.solve(structuredClone(first.mesh), beam);
  const resultHash = ({ displacementMm, stressMPa, vonMisesMPa, safetyFactor }) => hash(displacementMm, stressMPa, vonMisesMPa, safetyFactor);
  measured.hashes.result = await resultHash(first.result);
  ensure(measured.hashes.result === await resultHash(again) && JSON.stringify(again.summary) === JSON.stringify(first.result.summary), "the same solve gave other numbers");
  // To see how far browsers are apart.
  measured.numbers = { displacementMm: [...first.result.displacementMm], stressMPa: [...first.result.stressMPa] };
  const moved = structuredClone(again, { transfer: transferables(again) });
  ensure(again.displacementMm.length === 0 && moved.displacementMm.length === first.result.displacementMm.length, "the result can not be handed over");

  // ------------------------------------------------ A plate with a hole, two sizes
  const plate = { width: 60, thickness: 6, hole: 15, bore: bodyNamed("validation-plate").faces.findIndex(({ name }) => name.endsWith("hole.face.bore")) };
  const published = 2 + (1 - plate.hole / plate.width) ** 3;
  const faceAt = (name, axis, value) => bodyNamed(name).faces.findIndex(({ type, center }) => type === "plane" && center[axis] === value);
  const [left, right] = [faceAt("validation-plate", 0, 0), faceAt("validation-plate", 0, 120)];
  const factors = [];
  for (const finer of [1, 1.5]) {
    const mesh = await meshOf("validation-plate", { sizeMm: 6 / finer, faceSizes: [{ face: plate.bore, sizeMm: 1.5 / finer }] });
    ensure(mesh.faceSizes[0].usedSizeMm !== null && !mesh.coarsened && !mesh.stretched, "the size on the hole was not used");
    const result = solver.solve(mesh, studyOf([fixed(left)], [force(right, [1000, 0, 0])]));
    factors.push({ nodes: mesh.nodesMm.length / 3, factor: stressFactor(result, { bore: plate.bore, middle: 60, net: 1000 / ((plate.width - plate.hole) * plate.thickness) }, plate.thickness) });
  }
  measured.plate = { published, factors };
  const errors = factors.map(({ factor }) => Math.abs(factor / published - 1));
  log(`plate with a hole: published ${published.toFixed(3)}, ${factors.map(({ nodes, factor }, at) => `${factor.toFixed(3)} with ${nodes} nodes (${(100 * errors[at]).toFixed(1)}%)`).join(", ")}`);
  ensure(errors.every((error) => error < 0.03), "the stress at the hole is more than 3% off");
  // The published fit is not the limit of this plate: fine meshes settle 1.4% above it (KT_MARGIN in
  // libs/openfea-mesher/accuracy/parts.ts). So a finer mesh may come a little closer to that.
  ensure(errors[1] <= errors[0] + 0.003, "the finer mesh is worse");

  // ------------------------------------------------------ Faces of a filleted body
  {
    const name = "shelled-filleted-box";
    const mesh = await meshOf(name, { sizeMm: 5 });
    checkFaces(mesh, bodyNamed(name));
    const result = solver.solve(mesh, studyOf([fixed(12)], [{ type: "weight", direction: [0, 0, -1] }], { ...STEEL, densityKgPerM3: 7850 }));
    checkResult(mesh, result);
    checkFaces(result.surface, bodyNamed(name));
    measured.hashes[name] = await meshHash(mesh);
    log(`${name}: all ${mesh.faceCount} faces are where the kernel has them`);
  }

  // ---------------------------------------------------- A solid with closed cavities
  {
    const body = bodyNamed("cavity-two");
    const mesh = await meshOf(body.name, { sizeMm: 4 });
    checkFaces(mesh, body);
    const outside = new Set([0, 1, 2, 3, 4, 5]);
    const inside = body.faces.flatMap((_, face) => (outside.has(face) ? [] : [face]));
    const density = 7850;
    const result = solver.solve(mesh, studyOf([fixed(0)], [{ type: "pressure", faces: inside, pressureMPa: 10 }, { type: "weight", direction: [0, 0, -2] }], { ...STEEL, densityKgPerM3: density }));
    checkResult(mesh, result);
    const weight = body.volume * 1e-9 * density * 9.80665;
    ensure(near(result.summary.appliedForceN[2], -weight, 0.01) && balance(result.summary) < 1e-6 * 10 * 1000, `the pressure inside and the weight of ${weight} N add up to ${result.summary.appliedForceN} N`);
    ensure(result.summary.maxVonMisesMPa.value > 10 && inside.includes(result.summary.maxVonMisesMPa.face), "the pressure inside does not stress the wall of the cavity");
    log(`cavity-two: pressure on ${inside.length} faces inside, weight ${(-result.summary.appliedForceN[2]).toFixed(3)} N of ${weight.toFixed(3)} N`);
  }

  otherConditions(solver, first.mesh);
  await errorsOf(files, mesher, solver, first.mesh, beam, measured);
  log(`errors: ${measured.errors.join(", ")}`);
  return measured;
}

/** The supports and loads that the cases above leave out, on the beam. */
function otherConditions(solver, mesh) {
  const solve = (supports, loads, material) => solver.solve(mesh, studyOf(supports, loads, material)).summary;
  // Pulled along by a displacement alone: the force follows from E A / L.
  const pulled = solve([fixed(4, ["x"]), { type: "symmetry", faces: [2] }, { type: "symmetry", faces: [0] }, { type: "displacement", faces: [5], direction: "x", distanceMm: 0.1 }], []);
  ensure(near(pulled.maxVonMisesMPa.value, (0.1 / 200) * 200_000, 1e-6), `a bar pulled by 0.1 mm has ${pulled.maxVonMisesMPa.value} MPa`);
  // On springs under its end: u = F / (k A).
  const resting = solve([{ type: "elastic", faces: [4], normalStiffnessNPerMm3: 10, tangentialStiffnessNPerMm3: 10 }], [{ type: "pressure", faces: [5], pressureMPa: 5 }]);
  ensure(near(resting.maxDisplacementMm.value, 5 / 10 + (5 * 200) / 200_000, 0.01), `on springs the bar moves ${resting.maxDisplacementMm.value} mm`);
  ensure(near(resting.reactionForceN[0], 2000, 1e-6), `the springs push back with ${resting.reactionForceN} N`);
  const carried = solve([fixed(4)], [{ type: "payload", faces: [1, 5], massKg: 10, direction: [0, 0, -3] }]);
  ensure(near(carried.appliedForceN[2], -98.0665, 1e-6), `10 kg weigh ${carried.appliedForceN} N`);
  // Two faces share one force by their areas, and a load of zero beside it does nothing.
  const shared = solve([fixed(4)], [{ type: "force", faces: [1, 5], forceN: [0, 0, -100] }, force(0, [0, 0, 0])]);
  ensure(near(shared.appliedForceN[2], -100, 1e-6), `two faces take ${shared.appliedForceN} N`);
  // Only moved: no stress, and still a number everywhere.
  const shifted = solver.solve(mesh, studyOf([fixed(4, ["y", "z"]), { type: "displacement", faces: [4], direction: "x", distanceMm: 0.5 }], []));
  checkResult(mesh, shifted);
  ensure(near(shifted.summary.maxDisplacementMm.value, 0.5, 1e-9) && shifted.summary.minSafetyFactor === 10_000 && shifted.safetyFactor.every((value) => value === 10_000), `a body without stress has a safety factor of ${shifted.summary.minSafetyFactor}`);
  // Held along x only, and pushed along x only: usable, with a word about it.
  const loose = solver.solve(mesh, studyOf([fixed(4, ["x"])], [force(5, [500, 0, 0])]));
  ensure(loose.warnings.some(({ code }) => code === "free-motion"), "nothing was said about a part that can move");
}

/** Each error that can be had through the public API. */
async function errorsOf(files, mesher, solver, mesh, beam, measured) {
  const arena = await files.arena("beam-mm");
  const text = new TextDecoder().decode(arena);
  const document = (change) => {
    const parsed = JSON.parse(text);
    change(parsed);
    return new TextEncoder().encode(JSON.stringify(parsed));
  };
  const meshed = (body, options) => () => mesher.mesh({ arena, unit: "mm", ...body }, { sizeMm: 10, ...options });
  const solved = (change, options) => () => solver.solve(mesh, { ...beam, ...change }, options);
  const expected = {
    "wrong-wasm": [() => createMesher(files.solver), () => createSolver(new Uint8Array([1, 2, 3])), () => createSolver(files.mesher)],
    "invalid-mesh-options": [meshed({}, { sizeMm: -1 }), meshed({ unit: "ft" }), meshed({}, { faceSizes: [{ face: 0, sizeMm: 0 }] })],
    "unreadable-body": [meshed({ arena: new Uint8Array([1, 2, 3]) }), meshed({ arena: text })],
    "unsupported-body": [meshed({ arena: document((body) => (body.solid_roots = [])) })],
    "mesh-too-large": [meshed({}, { maxNodes: 10 })],
    "mesh-quality": [() => solver.solve({ ...mesh, minSicn: 0.01 }, beam)],
    "wrong-mesh": [() => solver.solve({ ...mesh, engine: "other" }, beam), () => solver.solve({ ...mesh, elements: mesh.elements.subarray(1) }, beam), () => solver.solve(JSON.parse(JSON.stringify(mesh)), beam)],
    "invalid-study": [solved({ type: "modal" }), solved({ loads: [force(5, [0, Number.NaN, 0])] }), solved({ supports: [fixed(4), { type: "symmetry", faces: [0, 2] }] }),
      solved({ supports: [fixed(4), { type: "displacement", faces: [0], direction: "z", distanceMm: 1 }] })],
    "missing-material-value": [solved({ loads: [{ type: "weight", direction: [0, 0, -1] }] }), solved({ material: { youngsModulusMPa: 1, poissonsRatio: 0.3 } })],
    "unknown-face": [solved({ loads: [force(6, [1, 0, 0])] })],
    "no-support": [solved({ supports: [] })],
    "no-load": [solved({ loads: [] }), solved({ loads: [force(5, [0, 0, 0])] })],
    unheld: [solved({ supports: [fixed(4, ["x"])] }), solved({ supports: [{ type: "elastic", faces: [4], normalStiffnessNPerMm3: 1, tangentialStiffnessNPerMm3: 0 }] })],
    "invalid-solve-options": [solved({}, { maxUnknowns: 0 })],
    "too-many-unknowns": [solved({}, { maxUnknowns: 1000 })],
    "not-enough-memory": [solved({}, { maxMemoryBytes: 1e6 })],
    stopped: [solved({}, { shouldStop: () => true })]
  };
  for (const [code, calls] of Object.entries(expected)) {
    for (const call of calls) {
      let error;
      try {
        await call();
      } catch (thrown) {
        error = thrown;
      }
      ensure(error instanceof EngineError && error.code === code, `instead of ${code} there was ${error?.code ?? error ?? "a result"}: ${error?.message} ${error?.details?.cause ?? ""}`);
      ensure(/^[A-Z0-9].*\.$/s.test(error.message) && !error.message.includes("undefined"), `no sentence: ${error.message}`);
    }
  }
  const { limit } = estimateSolve(mesh, { maxUnknowns: 1500 });
  const smaller = mesher.mesh({ arena, unit: "mm" }, { sizeMm: 10, maxNodes: limit.maxNodes });
  ensure(estimateSolve(smaller, { maxUnknowns: 1500 }).fits, "a mesh with the limit of the estimate does not fit");
  ensure(smaller.coarsened !== null || smaller.stretched !== null, "nothing was said about larger elements");
  // What the caller's own functions throw comes back as it is.
  const own = new Error("mine");
  let back;
  try {
    solver.solve(mesh, beam, { onProgress: () => { throw own; } });
  } catch (error) {
    back = error;
  }
  ensure(back === own, "the error of a callback was swallowed");
  measured.errors = Object.keys(expected);
}
