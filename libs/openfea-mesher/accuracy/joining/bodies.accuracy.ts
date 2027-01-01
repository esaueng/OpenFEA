import { existsSync, readFileSync } from "node:fs";
import { createCadReader } from "@openfea/cad";
import { generateSeriesBarsStep } from "../../../openfea-mesh-intake/src/stepFixtures";
import { ofThatSize, repositoryFile } from "../mesher";
import { joinedBar, measureBeam } from "../parts";
import { sizes } from "../sizes";

// The file that the app ships can not join bodies. Optimised or not makes no difference to a mesh, only to the time it takes.
const compiled = repositoryFile("libs/target/joining.wasm");
if (!existsSync(compiled)) throw new Error(`There is no ${compiled}. \`pnpm --filter @openfea/mesher build:joining\` makes it.`);
const reader = await createCadReader(readFileSync(compiled));

// A bar of 100 x 20 x 20 mm that its file has in two bodies, 60 and 40 mm long.
const file = new TextEncoder().encode(await generateSeriesBarsStep());
const bar = joinedBar((size) => ofThatSize(reader.meshStep(file, { ...size, bodies: { fuse: "touching" } }), size), [60, 40], 20);

// It has to bend like a bar of one piece.
sizes("two bars joined", "5.2", (factor) => measureBeam(bar, { length: 100, side: 20, force: 500 }, 5.2 * factor));
