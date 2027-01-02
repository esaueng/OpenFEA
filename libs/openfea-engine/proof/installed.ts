/** The installed package, and the mesher that the app ships. */
import { createCadReader } from "@openfea/cad";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll } from "vitest";
import { repositoryFile } from "../../openfea-mesher/accuracy/mesher";
import type * as Engine from "../src/api";
import { makeProject } from "./project.mjs";

const project = makeProject();
afterAll(() => project.remove());
const installed = join(project.folder, "node_modules/@openfea/engine/lib");
const engine = (await import(pathToFileURL(join(installed, "index.js")).href)) as typeof Engine;

export const mesher = await engine.createMesher(readFileSync(join(installed, "mesher.wasm")));
export const solver = await engine.createSolver(readFileSync(join(installed, "solver.wasm")));
export const app = await createCadReader(readFileSync(repositoryFile("libs/openfea-cad/src/generated/cad.wasm")));
export const arenaOf = (name: string) => new Uint8Array(readFileSync(repositoryFile(`libs/openfea-mesher/qualification/bodies/${name}.arena.json`)));
