// The proof of the package as another app gets it (README.md in the folder above).
//
//   node proof/run.mjs                      Node and Chromium; what CI runs
//   node proof/run.mjs node chromium webkit only these; webkit and firefox need PLAYWRIGHT
//   node proof/run.mjs --large chromium     measure large solves instead
//   node proof/run.mjs --from <spec>        install that, such as a commit on GitHub, and not the packed folder
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { launchChrome, launchPlaywright, proveInBrowser } from "./browser.mjs";
import { makeProject, qualification } from "./project.mjs";

const args = process.argv.slice(2);
const spec = args.includes("--from") ? args.splice(args.indexOf("--from"), 2)[1] : undefined;
const large = args.includes("--large") && args.splice(args.indexOf("--large"), 1).length > 0;
const places = args.length ? args : ["node", "chromium"];
const what = large ? "large" : "proof";
/** How far the numbers of two engines may be apart, as a share of the largest. The README promises it. */
const ACCURACY = 1e-6;

const project = makeProject(spec);
try {
  const results = {};
  for (const place of places) {
    console.log(`\n${place}`);
    const start = performance.now();
    results[place] = place === "node" ? inNode() : await proveInBrowser(project.folder, what, place === "chromium" ? launchChrome(project.folder) : launchPlaywright(place), 15 * 60_000);
    const { browser, rows, beam, plate, errors, hashes } = results[place];
    if (browser) console.log(browser);
    console.log(large ? rows : { beam, plate, errors: errors.length, hashes });
    console.log(`${((performance.now() - start) / 1000).toFixed(1)} s`);
  }
  if (!large) compare(results);
} finally {
  project.remove();
}

function inNode() {
  const out = join(project.folder, "measured.json");
  // Node has no rules for a page. This is the one of them that it knows.
  execFileSync(process.execPath, ["--disallow-code-generation-from-strings", "proof/node.mjs", join(qualification, "bodies"), out, what], { cwd: project.folder, stdio: "inherit" });
  const measured = JSON.parse(readFileSync(out, "utf8"));
  return large ? { rows: measured } : measured;
}

/** The same meshes to the last bit everywhere, and the same numbers up to rounding. */
function compare(results) {
  const [[reference, first], ...others] = Object.entries(results);
  for (const [place, { hashes, numbers }] of others) {
    const { result, ...meshes } = hashes;
    const { result: firstResult, ...firstMeshes } = first.hashes;
    if (JSON.stringify(meshes) !== JSON.stringify(firstMeshes)) throw new Error(`The meshes of ${place} are not those of ${reference}.`);
    for (const [name, values] of Object.entries(numbers)) {
      const largest = values.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
      const apart = values.reduce((most, value, at) => Math.max(most, Math.abs(value - first.numbers[name][at])), 0) / largest;
      console.log(`${place} and ${reference}: ${name} ${apart.toExponential(1)} of the largest apart${result === firstResult ? ", the same bytes" : ""}`);
      if (!(apart < ACCURACY)) throw new Error(`${name} of ${place} is further than ${ACCURACY} from ${reference}.`);
    }
  }
}
