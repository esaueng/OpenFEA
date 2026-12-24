import { describe, expect, test } from "vitest";
import { boundaryDefinition } from "@openfea/study-core";
import { SETTING_HELP } from "./settingHelp";

describe("setting help content", () => {
  test("documents every major configuration option with text", () => {
    for (const [id, help] of Object.entries(SETTING_HELP)) {
      expect(help.title.trim().length, id).toBeGreaterThan(3);
      expect(help.body.trim().length, id).toBeGreaterThan(40);
    }
  });

  test("explains layer direction in user-facing terms", () => {
    expect(SETTING_HELP.layerDirection.body).toContain("build plate");
    expect(SETTING_HELP.layerDirection.body).toContain("pulls the layers apart, where the part is weaker");
  });

  test("does not tell the reader the picked load point changes the solve", () => {
    // A force becomes a surface load over the whole selected face; the picked point only places its arrow.
    expect(boundaryDefinition("force").help).not.toMatch(/exact point/i);
    expect(boundaryDefinition("force").help).toMatch(/Where its arrow stands does not matter/);
  });
});
