// Regenerates the A-M3 STEP robustness corpus fixtures under
// libs/openfea-mesh-intake/fixtures/ from the deterministic gmsh-wasm OCC
// generators in stepFixtures.ts (box-with-bore.step predates this corpus and
// keeps its original generator, generateBoxWithBoreStep).
//
// Usage: npx tsx scripts/generate-step-corpus.mjs
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const fixturesDir = new URL("../libs/openfea-mesh-intake/fixtures/", import.meta.url);
const generators = await import("../libs/openfea-mesh-intake/src/stepFixtures.ts");

const corpus = [
  ["filleted-block.step", generators.generateFilletedBlockStep],
  ["multi-hole-plate.step", generators.generateMultiHolePlateStep],
  ["l-bracket-gusset.step", generators.generateLBracketGussetStep],
  ["thin-walled-tray.step", generators.generateThinWalledTrayStep],
  // Two bodies each, for the qualification list of our mesher.
  ["overlapping-t-bar.step", generators.generateOverlappingTBarStep],
  ["pin-in-block.step", generators.generatePinInBlockStep],
  ["stepped-pin.step", generators.generateSteppedPinStep],
  ["touching-t-bar.step", generators.generateTouchingTBarStep]
];

for (const [filename, generate] of corpus) {
  const step = await generate();
  const path = fileURLToPath(new URL(filename, fixturesDir));
  writeFileSync(path, step);
  console.log(`${filename}: ${step.length} bytes`);
}
