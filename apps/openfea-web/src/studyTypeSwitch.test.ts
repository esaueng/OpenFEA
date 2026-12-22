import { describe, expect, test } from "vitest";
import type { Study } from "@openfea/schema";
import { studyTypeSwitchHint } from "./studyTypeSwitch";

function study(type: Study["type"], setup: { constraints?: number; loads?: number; loadType?: string } = {}): Study {
  return {
    id: `study-${type}`,
    name: `My ${type}`,
    type,
    constraints: Array.from({ length: setup.constraints ?? 0 }, (_, index) => ({ id: `c${index}`, type: type === "steady_state_thermal" ? "prescribed_temperature" : "fixed" })),
    loads: Array.from({ length: setup.loads ?? 0 }, (_, index) => ({ id: `l${index}`, type: setup.loadType ?? (type === "steady_state_thermal" ? "heat_flux" : "force") }))
  } as unknown as Study;
}

describe("studyTypeSwitchHint", () => {
  test("a type the project already has opens that study", () => {
    const open = study("static_stress");
    expect(studyTypeSwitchHint(open, "modal_analysis", [open, study("modal_analysis")])).toBe("Opens the My modal_analysis study.");
  });

  test("another structural type is added with everything that applies to it", () => {
    const open = study("static_stress", { constraints: 1, loads: 1 });
    expect(studyTypeSwitchHint(open, "dynamic_structural", [open])).toBe("Adds a Dynamic study that starts from this one.");
  });

  test("crossing between structural and thermal says what is not copied", () => {
    const structural = study("static_stress", { constraints: 2, loads: 1 });
    expect(studyTypeSwitchHint(structural, "steady_state_thermal", [structural])).toBe("Adds a Thermal study that starts from this one. The supports and loads here do not apply to it and are not copied.");
    const thermal = study("steady_state_thermal", { constraints: 1 });
    expect(studyTypeSwitchHint(thermal, "static_stress", [thermal])).toBe("Adds a Static study that starts from this one. The thermal boundaries here do not apply to it and are not copied.");
    const empty = study("static_stress");
    expect(studyTypeSwitchHint(empty, "steady_state_thermal", [empty])).toBe("Adds a Thermal study that starts from this one.");
  });

  test("a load the other analysis cannot take is named even within one physics", () => {
    const heated = study("static_stress", { constraints: 1, loads: 2, loadType: "temperature" });
    expect(studyTypeSwitchHint(heated, "harmonic_response", [heated])).toContain("The loads here do not apply to it and are not copied.");
    expect(studyTypeSwitchHint(heated, "linear_buckling", [heated])).not.toContain("not copied");
  });

  test("the open study's own type does nothing", () => {
    const open = study("static_stress");
    expect(studyTypeSwitchHint(open, "static_stress", [open])).toBeNull();
  });
});
