// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { CustomMaterialSchema } from "@openfea/schema";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  MaterialLibraryModal,
  customMaterialFromDraft
} from "./SimulationWorkflow";
import { quantityFromText, quantityText } from "./panels/QuantityField";

afterEach(cleanup);

describe("material library", () => {
  test("renders grouped material categories with compatible-process preview and select action", () => {
    const html = renderToStaticMarkup(
      <MaterialLibraryModal
        open
        selectedMaterialId="mat-abs"
        assignedSelectionLabel="root"
        unitSystem="SI"
        onApply={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(html).toContain("Material library");
    expect(html).toContain("Search materials");
    expect(html).toContain("Metals");
    expect(html).toContain("Thermoplastics");
    expect(html).toContain("Composites");
    expect(html).toContain("Photopolymer resins");
    expect(html).toContain("ABS Plastic");
    expect(html).toContain("Acrylic PMMA");
    expect(html).toContain("3 compatible processes");
    expect(html).toContain("Compatible processes");
    expect(html).toContain("CNC machining");
    expect(html).toContain("Injection molding");
    expect(html).toContain("FDM printing");
    expect(html).not.toContain("SLA printing</li>");
    expect(html).toContain("Young&#x27;s modulus");
    expect(html).toContain("Poisson&#x27;s ratio");
    expect(html).toContain("Density");
    expect(html).toContain("Apply to");
    expect(html).toContain("root");
    expect(html).toContain("Select material");
    expect(html).toContain("Cancel");
  });

  test("converts custom material editor values without changing canonical SI storage", () => {
    expect(quantityText(68_947_572.93168, "strength", "US")).toBe("10");
    expect(quantityFromText("10", "strength", "US")).toBeCloseTo(68_947_572.93168, 3);
    expect(quantityText(2767.99047102, "density", "US")).toBe("0.1");
    expect(quantityFromText("0.1", "density", "US")).toBeCloseTo(2767.99047102, 6);
    expect(quantityFromText(quantityText(276e6, "strength", "SI"), "strength", "SI")).toBeCloseTo(276e6);
    // A coefficient per degree converts by 5/9 with no 32° offset.
    expect(quantityText(23.6e-6, "thermal_expansion", "SI")).toBe("23.6");
    expect(quantityText(23.6e-6, "thermal_expansion", "US")).toBe("13.1111");
  });

  test("saves thermal expansion with a custom material and leaves empty optional fields out", () => {
    const draft = {
      id: "0ac4dbda-1d37-43c0-b3ac-9d1d2cc28e84",
      name: " Invar ",
      category: "metal" as const,
      values: { youngsModulus: 141e9, poissonRatio: 0.29, density: 8050, yieldStrength: 240e6, ultimateStrength: Number.NaN, thermalConductivity: Number.NaN, thermalExpansionCoefficient: 1.2e-6 }
    };
    const saved = customMaterialFromDraft(draft);
    if ("error" in saved) throw new Error(saved.error);
    expect(CustomMaterialSchema.parse(saved.material)).toEqual({ id: draft.id, name: "Invar", category: "metal", youngsModulus: 141e9, poissonRatio: 0.29, density: 8050, yieldStrength: 240e6, thermalExpansionCoefficient: 1.2e-6, verification: "user_supplied_unverified" });

    const refused = (values: Partial<typeof draft.values>) => customMaterialFromDraft({ ...draft, values: { ...draft.values, ...values } });
    // 1.2 typed as 1/K instead of µm/(m·°C).
    expect(refused({ thermalExpansionCoefficient: 1.2 })).toEqual({ error: "Thermal expansion is too large for a solid. Check its unit." });
    expect(refused({ density: Number.NaN })).toHaveProperty("error");
    expect(refused({ poissonRatio: 0.5 })).toHaveProperty("error");
    expect(refused({ ultimateStrength: 200e6 })).toEqual({ error: "Ultimate strength cannot be below the yield strength." });
    expect(refused({ thermalConductivity: 0 })).toHaveProperty("error");
    // Text that cannot be read is no empty field: the property would be gone without a word.
    expect(customMaterialFromDraft({ ...draft, unreadable: ["ultimateStrength"] })).toEqual({ error: "Ultimate strength cannot be read. Correct it or clear the field." });
  });

  test("a custom material is not saved while a field holds text that cannot be read", () => {
    const save = vi.fn();
    render(<MaterialLibraryModal open selectedMaterialId="mat-steel" assignedSelectionLabel="root" unitSystem="SI" onApply={vi.fn()} onSaveCustomMaterial={save} onClose={vi.fn()} />);
    fireEvent.click(screen.getByText(/Duplicate/));
    const expansion = screen.getByLabelText(/Thermal expansion/);
    const submit = () => fireEvent.click(screen.getByText("Save custom material"));
    fireEvent.change(expansion, { target: { value: "12 kN" } });
    submit();
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByText("Thermal expansion cannot be read. Correct it or clear the field.")).toBeTruthy();
    fireEvent.change(expansion, { target: { value: "" } });
    submit();
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0]![0]).not.toHaveProperty("thermalExpansionCoefficient");
  });

  test("the library shows each property in the project's unit", () => {
    const library = (unitSystem: "SI" | "US") => renderToStaticMarkup(
      <MaterialLibraryModal open selectedMaterialId="mat-aluminum-6061" assignedSelectionLabel="root" unitSystem={unitSystem} onApply={vi.fn()} onClose={vi.fn()} />
    );
    expect(library("SI")).toContain("<span>Thermal expansion</span><strong>23.6 µm/(m·°C)</strong>");
    expect(library("SI")).toContain("<span>Thermal conductivity</span><strong>167 W/(m·K)</strong>");
    expect(library("US")).toContain("<span>Thermal conductivity</span><strong>96.49 BTU/(h·ft·°F)</strong>");
    expect(library("US")).toContain("µin/(in·°F)");
  });

  test("marks project custom materials unverified and disables deletion while assigned", () => {
    const custom = {
      id: "0ac4dbda-1d37-43c0-b3ac-9d1d2cc28e84",
      name: "Shop aluminum",
      category: "metal" as const,
      youngsModulus: 70e9,
      poissonRatio: 0.33,
      density: 2710,
      yieldStrength: 290e6,
      verification: "user_supplied_unverified" as const
    };
    const html = renderToStaticMarkup(
      <MaterialLibraryModal
        open
        selectedMaterialId={custom.id}
        assignedSelectionLabel="body"
        unitSystem="SI"
        materials={[custom]}
        customMaterialIds={[custom.id]}
        assignedMaterialIds={[custom.id]}
        onApply={vi.fn()}
        onSaveCustomMaterial={vi.fn()}
        onDeleteCustomMaterial={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(html).toContain("User-supplied · unverified");
    expect(html).toContain("Duplicate &amp; edit");
    expect(html).toMatch(/disabled=""[^>]*title="Assigned custom materials cannot be deleted\."[^>]*>Delete/);
  });
});
