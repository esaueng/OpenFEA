import { CadRefusal, type CadRefusalCode } from "@openfea/cad";
import { describe, expect, it } from "vitest";
import { meshFailure, previewFailure, repairFailure, uncheckedBecause } from "./refusals";

const CODES: Record<CadRefusalCode, true> = {
  "no-solids": true, "not-solid": true, "not-closed": true, "inside-out": true, "mixed-sides": true, unreadable: true, damaged: true, unmeasurable: true,
  untriangulated: true, "too-large": true, unsupported: true, "no-joining": true, overlap: true, materials: true, unmeshed: true, stopped: true
};
const ALL = Object.keys(CODES) as CadRefusalCode[];
const wordsOf = (error: unknown) => (error as Error).message;

describe("a part that gets no mesh", () => {
  it.each(ALL)("is told so in a full sentence, with what can be done: %s", (code) => {
    const error = meshFailure(new CadRefusal(code, "parse error: face 3 has no mesh"));
    expect(error).toMatchObject({ name: "CadRefusal", code });
    expect(wordsOf(error)).toMatch(/^(The|This|Face 3) [^{}]*\.$/);
    expect(wordsOf(error)).not.toMatch(/parse error|undefined|\.\./);
  });

  it("is never called damaged for what our reader cannot read", () => {
    for (const code of ["unreadable", "damaged", "unsupported"] as const) {
      expect(wordsOf(meshFailure(new CadRefusal(code, "unknown surface")))).not.toMatch(/damaged|broken|invalid/);
    }
  });

  it("says where it went wrong, and leaves out the end of a long list", () => {
    expect(wordsOf(meshFailure(new CadRefusal("unsupported", "bodies 1 and 2: they overlap.")))).toBe("This part cannot be meshed here: bodies 1 and 2: they overlap.");
    expect(wordsOf(meshFailure(new CadRefusal("unsupported", "x".repeat(5_000)))).length).toBeLessThan(700);
  });

  it("gives places and lengths in few digits", () => {
    expect(wordsOf(meshFailure(new CadRefusal("unsupported", "bodies 3 and 10: they overlap at (-7.995897104808559, 0, 56.11)")))).toContain("at (-8, 0, 56.11).");
    expect(wordsOf(meshFailure(new CadRefusal("unreadable", "the edge misses its curve by 6.164947e-5 mm")))).toContain("by 0.000062 mm.");
  });

  it("is told which bodies overlap, without the words of the kernel", () => {
    expect(wordsOf(meshFailure(new CadRefusal("overlap", "bodies 1 and 2 overlap at (0.5494, -5.9748, 56.9238) and can not be joined: operation error: exact-only policy")))).toBe(
      "Bodies 1 and 2 overlap at (0.55, -5.97, 56.92) mm, and they cannot be joined here. Join them or remove the overlap in your CAD program, and upload the part again."
    );
    expect(wordsOf(meshFailure(new CadRefusal("materials", "bodies 3 and 4 overlap and are not of the same material, so it is not clear what the place where they overlap is made of")))).toMatch(
      /^Bodies 3 and 4 overlap .* made of\. Give them the same material, or remove the overlap in your CAD program\.$/
    );
  });

  it("is told when the program broke down, without its own words", () => {
    const broke = meshFailure(new WebAssembly.RuntimeError("unreachable"));
    expect(broke).toMatchObject({ code: "stopped", message: "The mesher broke down on this part. Try a finer or a coarser mesh." });
  });

  it("keeps errors that have words of their own", () => {
    for (const error of [new Error("The part could not be loaded."), Object.assign(new Error("Stopped."), { name: "AbortError" }), "a string", undefined]) {
      expect(meshFailure(error)).toBe(error);
      expect(repairFailure(error)).toBe(error);
      expect(previewFailure(error)).toBe(error);
    }
  });
});

describe("a part that is not checked", () => {
  it.each([...ALL, "timeout", "anything else", undefined])("is not called bad: %s", (code) => {
    const words = uncheckedBecause(Object.assign(new Error("raw words"), { code }));
    expect(words).toMatch(/^Whether this part is a closed solid is not known, because [^{}]*[a-z]\.$/);
    expect(words).not.toMatch(/raw words|undefined|damaged/);
  });
});

it("tells who wants the gaps closed or the part shown what to do", () => {
  const refusal = new CadRefusal("unsupported", "the opening is not flat");
  expect(wordsOf(repairFailure(refusal))).toBe("The gaps could not be closed here. Close them in your CAD program and upload the part again.");
  expect(wordsOf(previewFailure(refusal))).toBe("The shape in this STEP file cannot be read here. Export the part again from your CAD program as a solid body, and upload it.");
});
