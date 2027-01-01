import { mergeConfig } from "vitest/config";
import accuracy from "../vitest.config";

// On its own, because it needs the build of the mesher that joins bodies.
export default mergeConfig(accuracy, { test: { root: import.meta.dirname } });
