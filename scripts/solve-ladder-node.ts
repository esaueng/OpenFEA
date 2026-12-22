// Node (V8) reference run for the solve ladder (plan 036 R5.1). Runs the same
// cases through the same code as the browser worker (solveLadderRun.ts) and
// records the parity reference that scripts/verify-solve-ladder.mjs compares
// browser results against. Re-run it only when the solver or the fixtures
// change; each entry is keyed by the fixture fingerprint.
//
// Every case runs in its own process, so its memory peaks are its own.
//
// Usage: pnpm build:core && pnpm exec tsx scripts/solve-ladder-node.ts [--cases=id,id] [--rungs=30k,75k] [--threads=3]
// Env: LADDER_REFERENCE_PATH (default docs/validation/solve-ladder/reference-node.json)
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism, cpus, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { createKernel } from "../packages/kernel/dist/index.js";
import { ladderCases, type LadderCase } from "../apps/openfea-web/src/workers/solveLadderFixtures";
import { ladderCaseId, runLadderCase } from "../apps/openfea-web/src/workers/solveLadderRun";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const referencePath = process.env.LADDER_REFERENCE_PATH ?? join(repoRoot, "docs/validation/solve-ladder/reference-node.json");
const argument = (name: string) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3).split(",");
const caseFilter = argument("cases");
const rungFilter = argument("rungs");
// As in the browser's solve worker, which leaves a core to the page.
const threads = Number(argument("threads")?.[0] ?? Math.max(1, Math.min(8, availableParallelism() - 1)));

type ReferenceFile = { generatedBy: string; runtime: Record<string, unknown>; cases: Record<string, unknown> };

const selected = ladderCases().filter((entry) =>
  (!caseFilter || caseFilter.includes(ladderCaseId(entry))) && (!rungFilter || rungFilter.includes(entry.rung)));
if (selected.length === 1) await record(selected[0]!);
else for (const entry of selected) runInOwnProcess(ladderCaseId(entry));

function runInOwnProcess(caseId: string): void {
  const script = fileURLToPath(import.meta.url);
  const child = spawnSync(process.execPath, [...process.execArgv, script, `--cases=${caseId}`, `--threads=${threads}`], { stdio: "inherit" });
  if (child.status !== 0) console.log(`[node] ${caseId} FAIL: the process ended with ${child.signal ?? `status ${child.status}`}`);
}

async function record(entry: LadderCase): Promise<void> {
  const caseId = ladderCaseId(entry);
  const started = Date.now();
  const kernel = await createKernel({
    threads,
    spawnHelper: (start) => {
      const helper = new Worker(new URL("../packages/kernel/tests/helperThread.mjs", import.meta.url));
      helper.postMessage(start);
      return { terminate: () => void helper.terminate() };
    }
  });
  const result = runLadderCase(entry, kernel);
  kernel.dispose();
  console.log(`[node] ${caseId} ${result.ok ? "ok" : `FAIL ${result.error.split("\n")[0]}`} in ${Math.round((Date.now() - started) / 1000)} s`);

  const reference: ReferenceFile = existsSync(referencePath)
    ? (JSON.parse(readFileSync(referencePath, "utf8")) as ReferenceFile)
    : { generatedBy: "scripts/solve-ladder-node.ts", runtime: {}, cases: {} };
  reference.runtime = {
    node: process.version,
    v8: process.versions.v8,
    platform: `${process.platform}-${process.arch}`,
    cpu: cpus()[0]?.model,
    logicalCpus: cpus().length,
    totalMemoryBytes: totalmem()
  };
  reference.cases[caseId] = { ...result, processPeakBytes: process.resourceUsage().maxRSS * 1024, measuredAt: new Date().toISOString() };
  mkdirSync(dirname(referencePath), { recursive: true });
  writeFileSync(referencePath, `${JSON.stringify(reference, null, 2)}\n`);
}
