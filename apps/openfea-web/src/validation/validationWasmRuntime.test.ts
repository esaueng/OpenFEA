import { describe, expect, test } from "vitest";
import { validationOcctImportOptions } from "./validationWasmRuntime";

describe("validation WASM runtime", () => {
  test("routes OCCT wasm requests to Vite's emitted asset", () => {
    const options = validationOcctImportOptions("/assets/occt-import-js-test.wasm");

    expect(options.locateFile?.("occt-import-js.wasm")).toBe("/assets/occt-import-js-test.wasm");
    expect(options.locateFile?.("support.data")).toBe("support.data");
  });
});
