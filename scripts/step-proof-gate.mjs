// What the STEP proof of verify-wasm-mesh-browser.mjs has to show, apart from its browser.

/** The faces of box-with-bore.step, 60x40x20 mm with a 12 mm bore, by the number they have in the file. */
export const STEP_PROOF_FACES = {
  // The end at x = 0.
  fixed_support: { faceId: "step-face-0", areaMm2: 40 * 20 },
  // The top, with the bore through it.
  load_surface: { faceId: "step-face-2", areaMm2: 60 * 40 - Math.PI * 6 ** 2 }
};

/** Straight edges around the bore leave the top a little larger. */
const AREA_TOLERANCE = 0.01;

/** Everything that is wrong with a result of the STEP proof. Empty when it passes. */
export function stepProofFaults({ mesher, mappings = [], solve }) {
  const faults = [];
  if (mesher !== "openfea") faults.push(`the mesh is by ${mesher}, not by our own mesher`);
  for (const [role, { faceId, areaMm2 }] of Object.entries(STEP_PROOF_FACES)) {
    const found = mappings.filter((mapping) => mapping.role === role);
    if (found.length !== 1) {
      faults.push(`${role}: mapped ${found.length} times`);
      continue;
    }
    const { mode, facetFaceIds, areaMm2: area } = found[0];
    if (mode !== "byFace") faults.push(`${role}: mapped ${mode}, not byFace`);
    if (facetFaceIds?.join() !== faceId) faults.push(`${role}: acts on ${facetFaceIds?.join(", ") || "no face"}, not on ${faceId}`);
    if (!(Math.abs(area / areaMm2 - 1) <= AREA_TOLERANCE)) faults.push(`${role}: acts on ${area} mm², not on ${areaMm2.toFixed(1)} mm²`);
  }
  if (!solve?.ok) faults.push(`no solution: ${solve?.reason ?? "no reason given"}`);
  else if (solve.reactionMatchesApplied !== true) faults.push(`the reaction is ${solve.reactionForce} N for ${solve.appliedForce} N`);
  return faults;
}
