import { readFileSync, readdirSync } from "node:fs";
import * as generated from "../../../../libs/openfea-mesh-intake/src/stepFixtures";

const FIXTURES = new URL("../../../../libs/openfea-mesh-intake/fixtures/", import.meta.url);

/** Every STEP part of this repository, by name. */
export const stepParts: Array<[string, () => Promise<string>]> = [
  ...readdirSync(FIXTURES).filter((name) => name.endsWith(".step")).map((name): [string, () => Promise<string>] => [name, async () => readFileSync(new URL(name, FIXTURES), "utf8")]),
  ...Object.entries(generated).filter(([name]) => name.startsWith("generate")).map(([name, make]): [string, () => Promise<string>] => [
    name.slice(8, -4),
    () => name === "generateBoltedBracketStep" ? generated.generateBoltedBracketStep(120) : name === "generateLappedPlatesStep" ? generated.generateLappedPlatesStep(5) : (make as () => Promise<string>)()
  ])
];
