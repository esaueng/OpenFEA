import { parentPort } from "node:worker_threads";
import { runKernelHelper } from "../dist/helper.js";

parentPort.once("message", runKernelHelper);
