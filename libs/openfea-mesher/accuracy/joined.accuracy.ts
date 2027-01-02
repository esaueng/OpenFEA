/** Two bodies that are joined before the mesh have to bend like a bar of one piece. */
import { generateSeriesBarsStep } from "../../openfea-mesh-intake/src/stepFixtures";
import { meshStep } from "./mesher";
import { joinedBar, measureBeam } from "./parts";
import { sizes } from "./sizes";

// A bar of 100 x 20 x 20 mm that its file has in two bodies, 60 and 40 mm long.
const file = new TextEncoder().encode(await generateSeriesBarsStep());
const bar = joinedBar((size) => meshStep(file, size, { fuse: "touching" }), [60, 40], 20);

sizes("two bars joined", "5.2", (factor) => measureBeam(bar, { length: 100, side: 20, force: 500 }, 5.2 * factor));
