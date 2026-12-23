// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { STUDY_ANALYSIS_TYPES, type DisplayModel, type Load, type Study } from "@openfea/schema";
import { STUDY_TYPES } from "@openfea/study-core";
import { afterEach, describe, expect, test } from "vitest";
import { directionVectorFor } from "../../../loadPreview";
import { sampleProject } from "../../../state/testSupport";
import { entryTitle } from "./entryText";
import { bore, button, choose, enter, face, field, FS1, L1, load, part, select, showPart, side, studyWith, support, takeFrom, top, type } from "./testPart";

afterEach(cleanup);

const down = { value: 500, units: "N", direction: [0, 0, -1], directionMode: "-Z" };
const intoTop = { value: 100, units: "kPa", direction: [0, 0, -1], directionMode: "Opposite normal" };
/** The rows of the list, with plain spaces between numbers and units. */
const list = () => [...document.querySelectorAll(".editable-item")].map((row) => row.textContent!.replaceAll("\u00a0", " "));
const typesOffered = (what: string) => [...screen.getByRole("region", { name: `Add a ${what}` }).querySelectorAll(".add-entry-types button")].map(({ textContent }) => textContent);
const asks = (what = "load") => within(screen.getByRole("region", { name: `Add a ${what}` })).getByRole("status").textContent;

describe("adding a load", () => {
  test("with a face picked makes it there, without a size, and opens its form with the cursor in it", () => {
    const app = showPart(studyWith());
    expect(asks()).toBe("Click a face on the part, then choose what acts on it.");
    act(() => app.pick(top));
    expect(asks()).toBe("On Top face.");
    fireEvent.click(button("Pressure"));
    expect(app.study().loads).toMatchObject([{ type: "pressure", selectionRef: "s-top", parameters: { units: "kPa", direction: [0, 0, -1], directionMode: "Opposite normal" } }]);
    expect(app.study().loads[0]!.parameters).not.toHaveProperty("value");
    expect(app.openEntry()).toEqual({ kind: "load", id: app.study().loads[0]!.id });
    expect(document.activeElement).toBe(field("Pressure"));
    expect([field("Pressure").value, field("Pressure").placeholder]).toEqual(["", "2 MPa"]);
  });

  test("with several faces picked acts on all of them", () => {
    const app = showPart(studyWith());
    act(() => app.pick(top));
    act(() => app.toggle(side));
    expect(asks()).toBe("On 2 faces.");
    fireEvent.click(button("Force"));
    expect(app.study().loads[0]).toMatchObject({ selectionRef: "s-top", selectionRefs: ["s-side"] });
  });

  test("with none picked asks for the face first, which can be chosen with the keyboard", () => {
    const app = showPart(studyWith());
    fireEvent.click(button("Force"));
    expect(app.study().loads).toEqual([]);
    expect(asks()).toBe("Click the face the force acts on.");
    expect(button("Force").getAttribute("aria-pressed")).toBe("true");
    expect(app.store.getState().drafts.nextType).toBe("force");
    takeFrom("Choose a face", "Side face");
    expect(app.study().loads).toMatchObject([{ type: "force", selectionRef: "s-side" }]);
    expect(app.store.getState().drafts.nextType).toBeNull();
    expect(document.activeElement).toBe(field("Force"));
  });

  test("a pressure follows a bore; a force gets a global axis there", () => {
    const app = showPart(studyWith());
    act(() => app.pick(bore));
    fireEvent.click(button("Pressure"));
    expect(app.study().loads[0]!.parameters.directionMode).toBe("Opposite normal");
    act(() => app.selection.goToStep("loads"));
    act(() => app.pick(bore));
    fireEvent.click(button("Force"));
    expect(app.study().loads[1]!.parameters).toMatchObject({ direction: [0, 0, -1], directionMode: "-Z" });
    choose("Direction", "Opposite normal");
    expect(screen.getByRole("alert").textContent).toMatch(/no single direction\. Choose a global axis\./);
    expect(app.study().loads[1]!.parameters.directionMode).toBe("-Z");
  });

  test("the same type again on a face where one waits for its size opens that one, and a finished one is no obstacle", () => {
    const app = showPart(studyWith());
    act(() => app.pick(top));
    fireEvent.click(button("Force"));
    act(() => app.selection.goToStep("loads"));
    act(() => app.pick(top));
    fireEvent.click(button("Force"));
    expect(app.study().loads).toHaveLength(1);
    enter("Force", "5");
    act(() => app.selection.goToStep("loads"));
    act(() => app.pick(top));
    fireEvent.click(button("Force"));
    expect(app.study().loads).toHaveLength(2);
  });

  test("the same load twice on a face counts twice, which its form and the list say", () => {
    const app = showPart(studyWith());
    for (const size of ["5", "5"]) {
      act(() => app.selection.goToStep("loads"));
      act(() => app.pick(top));
      fireEvent.click(button("Force"));
      enter("Force", size);
    }
    expect(screen.getByText("L1 is the same load on the same face. Both count.")).toBeTruthy();
    enter("Force", "6");
    expect(screen.queryByText(/is the same load/)).toBeNull();
    act(() => app.undo());
    act(() => app.selection.goToStep("loads"));
    expect(screen.getByText("L2 is the same load on the same face. Both count.")).toBeTruthy();
  });

  test("a load of the whole part needs no face; a carried object asks for its body", () => {
    const app = showPart(studyWith());
    fireEvent.click(button(entryTitle("volume_force")));
    expect(app.study().loads[0]).toMatchObject({ type: "volume_force", selectionRef: "s-body" });
    act(() => app.selection.goToStep("loads"));
    fireEvent.click(button("Payload mass"));
    expect(asks()).toBe("Click the body the part carries.");
    expect(screen.queryByRole("button", { name: "Choose a face" })).toBeNull();
    expect(app.study().loads).toHaveLength(1);
  });
});

describe("adding a support", () => {
  test("holds the face at once, and a face that is held already says by what", () => {
    const app = showPart(studyWith(), { step: "supports" });
    act(() => app.pick(top));
    fireEvent.click(button("Fixed"));
    expect(app.study().constraints).toMatchObject([{ type: "fixed", selectionRef: "s-top" }]);
    expect(app.status()).toBe("FS 1 fixed support added.");
    act(() => app.selection.goToStep("supports"));
    act(() => app.pick(top));
    expect(button("Fixed")).toMatchObject({ title: "FS 1 already acts here. Click it to change it." });
    expect(button("Fixed").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button("Fixed"));
    expect(app.study().constraints).toHaveLength(1);
  });

  test("an elastic one has the cursor in its first stiffness, a symmetry has none", () => {
    const app = showPart(studyWith(), { step: "supports" });
    act(() => app.pick(top));
    fireEvent.click(button("Elastic"));
    expect(document.activeElement).toBe(field("Normal stiffness"));
    act(() => app.selection.goToStep("supports"));
    act(() => app.pick(side));
    fireEvent.click(button("Symmetry"));
    expect(select("Type").value).toBe("symmetry");
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

describe("the list", () => {
  test.each([["loads", { loads: [load("L1", "pressure", intoTop), load("L2", "force", down, "s-side")] }, "L2", "load"], ["supports", { constraints: [support("FS 1", "fixed"), support("FS 2", "fixed", {}, "s-side")] }, "FS 2", "support"]] as const)("of the %s opens a form with a click, which leads back to it", (step, setup, id, kind) => {
    const app = showPart(studyWith(setup), { step });
    fireEvent.click(button(new RegExp(`^${id} · `)));
    expect(app.openEntry()).toEqual({ kind, id });
    expect(screen.getByRole("group", { name: new RegExp(`^${id} `) })).toBeTruthy();
    expect(list()).toEqual([]);
    fireEvent.click(button(/^Back to all/));
    expect(app.openEntry()).toBeNull();
    expect(list()).toHaveLength(2);
    fireEvent.click(button(`Remove ${id}`));
    expect(list()).toHaveLength(1);
    expect(app.steps()).toBe(1);
  });

  test("an entry opened elsewhere, as from the outline, takes the place of the open form", () => {
    const app = showPart(studyWith({ loads: [load("L1", "pressure", intoTop), load("L2", "force", down)] }), { openEntry: L1 });
    act(() => app.selection.openEntry("load", "L2"));
    expect(screen.getByRole("heading", { name: "L2 Force" })).toBeTruthy();
    // The cursor stays where the user is.
    expect(document.activeElement).not.toBe(field("Force"));
  });

  test("says which entry still waits for its number", () => {
    const { value: _value, ...unsized } = down;
    showPart(studyWith({ loads: [load("L1", "force", unsized)] }));
    expect(list()).toEqual(["L1 · ForceTop face · along global -Z (into the face)Type the force."]);
  });

  test("a load says where it acts and along what, led by the direction that was chosen", async () => {
    const { displayModel, study } = await sampleProject();
    const topFace = displayModel.faces.find(({ id }) => id === "face-load-top")!;
    const minusZ = directionVectorFor("-Z", topFace, displayModel);
    // On this face -Z is also the inward normal. The sample's own load has a vector only, no stored choice.
    expect(minusZ.map((value) => value + 0)).toEqual([0, -1, 0]);
    const added: Load = { ...load("L2", "force", { ...down, direction: minusZ, applicationPoint: topFace.center }), selectionRef: study.loads[0]!.selectionRef };
    const older: Load = { ...added, id: "L1", parameters: { value: 500, units: "N", direction: [0, -1, 0] } };
    showPart({ ...study, loads: [older, added], loadCases: [] } as Study, { displayModel });
    expect(list()[0]).toContain(`${topFace.label} · into the face (along global -Z)`);
    expect(list()[1]).toContain(`${topFace.label} · along global -Z (into the face)`);
    expect(document.body.textContent).not.toContain("point load");
  });

  test("a typed direction, a remote point, a pressure in a fixed direction and one in another unit read as what they are", () => {
    showPart(studyWith({ loads: [
      load("L1", "force", { ...down, direction: [Math.SQRT1_2, 0, -Math.SQRT1_2] }),
      load("L2", "remote_force", { ...down, remotePoint: [0, 0, 0] }),
      load("L3", "pressure", { ...intoTop, directionMode: "-Z" }, "s-side"),
      load("L4", "pressure", { ...intoTop, value: 1, units: "MPa" })
    ] }));
    const [typed, remote, fixed, older] = list();
    expect(typed).toContain("Top face · along (0.71, 0, -0.71)");
    expect(remote).toContain("via remote point");
    expect(fixed).toContain("Side face · in the fixed direction -Z");
    expect(fixed).toMatch(/the solver applies it as a traction\. Choose a side/);
    expect(older).toContain("L4 · Pressure 1,000 kPa");
  });

  test("a support says what it holds, and that partly holding is new", () => {
    showPart(studyWith({ constraints: [support("FS 1", "fixed", { components: ["x", "z"] }), support("SYM 1", "symmetry", {}, "s-side")] }), { step: "supports" });
    expect(list()[0]).toContain("FS 1 · Fixed support (X, Z; Y free)");
    expect(list()[1]).toContain("SYM 1 · Symmetry / roller (holds X, the face normal)");
    cleanup();
    showPart(studyWith({ constraints: [support("FS 1", "fixed")] }), { step: "supports" });
    expect(list()[0]).toContain("FS 1 · Fixed support (X, Y, Z)");
  });

  test("an elastic support shows both stiffnesses in the project's unit", () => {
    const elastic = studyWith({ constraints: [support("ES 1", "elastic_support", { normalStiffness: 5e7, tangentialStiffness: 2.5e7, units: "N/m^3" })] });
    showPart(elastic, { step: "supports" });
    expect(list()[0]).toContain("ES 1 · Elastic support (normal 0.05 N/mm³, tangential 0.025 N/mm³)");
    cleanup();
    showPart(elastic, { step: "supports", unitSystem: "US" });
    expect(list()[0]).toMatch(/ES 1 · Elastic support \(normal 184(\.\d+)? lbf\/in³/);
  });

  test("temperatures, convection and displacements read in the project's units", () => {
    const thermal = studyWith({ type: "steady_state_thermal", constraints: [support("T 1", "prescribed_temperature", { value: 100, units: "°C" }), support("CV 1", "convection", { coefficient: 25, ambientTemperature: 20, units: "W/(m²·K)" }, "s-side")] });
    showPart(thermal, { step: "supports", unitSystem: "US" });
    expect(list()[0]).toContain("Fixed temperature (212 °F)");
    expect(document.body.textContent).not.toContain("°C");
    cleanup();
    showPart(thermal, { step: "supports" });
    expect(list()[1]).toContain("CV 1 · Convection (25 W/(m²·K), fluid at 20 °C)");
    cleanup();
    const displaced = studyWith({ constraints: [support("PD 1", "prescribed_displacement", { value: 2.54, units: "mm", component: "x" })] });
    showPart(displaced, { step: "supports", unitSystem: "US" });
    expect(list()[0]).toContain("Prescribed displacement (0.1 in x)");
    cleanup();
    showPart(displaced, { step: "supports" });
    expect(list()[0]).toContain("Prescribed displacement (2.54 mm x)");
  });
});

describe("faces of a STEP part", () => {
  // 645.16 mm² is exactly 1 in². Face labels carry the importer's area suffix, as stepFaces.ts writes and saves them.
  const step: DisplayModel = { ...part, faces: [
    face("f1", "+Z planar face F1 (645 mm²)", [0, 0, 1], { area: 645.16 }),
    face("f2", "-Z planar face F2 (1,290 mm²)", [0, 0, -1], { area: 1290.32 }),
    face("f3", "Cylindrical hole wall F3 (1,935 mm²)", [0, 0, 1], { area: 1935.48 })
  ] };
  const [f1, f2] = step.faces;
  const holes = { id: "selection-named-holes", name: "Bolt holes", entityType: "face" as const, geometryRefs: ["f1", "f3"].map((entityId) => ({ bodyId: "body", entityType: "face" as const, entityId, label: entityId })), fingerprint: 'faceset:v1:["f1","f3"]' };
  const show = (patch: Partial<Study>, options: Parameters<typeof showPart>[1]) => showPart(studyWith({ namedSelections: [...studyWith({}, step).namedSelections, holes], ...patch }, step), { displayModel: step, unitSystem: "US", ...options });

  test("read their area in in² where the project is in US units, in the list, the picked face, the menu and the form", () => {
    const app = show({ constraints: [support("FS 1", "fixed", {}, "s-f1")] }, { step: "supports" });
    act(() => app.pick(f1!));
    expect(asks("support")).toBe("On +Z planar face F1 (1 in²).");
    fireEvent.click(button("Choose another face"));
    expect(screen.getAllByRole("menuitem").map(({ textContent }) => textContent)).toEqual(["Bolt holes (2 faces)", "+Z planar face F1 (1 in²)", "-Z planar face F2 (2 in²)", "Cylindrical hole wall F3 (3 in²)"]);
    expect(document.body.textContent).not.toContain("mm²");
    act(() => app.selection.openEntry("support", "FS 1"));
    expect(screen.getByRole("listitem").textContent).toBe("+Z planar face F1 (1 in²)");
    cleanup();
    const metric = show({}, { step: "supports", unitSystem: "SI" });
    act(() => metric.pick(f1!));
    expect(asks("support")).toBe("On +Z planar face F1 (645 mm²).");
  });

  test("an entry on several faces counts and lists them, and says how a load is shared", () => {
    const several = { constraints: [{ ...support("FS 1", "fixed", {}, "s-f1"), selectionRefs: ["s-f2"] }], loads: [{ ...load("L1", "force", { ...down, value: 445 }, "s-f2"), selectionRefs: ["s-f3", "s-f1"] }] };
    show(several, { step: "supports" });
    expect(list()[0]).toContain("+Z planar face F1 (1 in²) +1 face");
    expect(list()[0]).toContain("2 faces: +Z planar face F1 (1 in²), -Z planar face F2 (2 in²)");
    cleanup();
    show(several, { step: "loads" });
    expect(list()[0]).toContain("-Z planar face F2 (2 in²) +2 faces");
    expect(list()[0]).toContain("3 faces: -Z planar face F2 (2 in²), Cylindrical hole wall F3 (3 in²), +Z planar face F1 (1 in²) (total force shared by area)");
    cleanup();
    show({ constraints: [support("FS 1", "fixed", {}, "s-f1")] }, { step: "supports" });
    expect(list()[0]).not.toMatch(/\d faces/);
  });

  test("a name can be what an entry acts on: it is listed by it, and choosing the name puts a new one there", () => {
    const app = show({ constraints: [support("FS 1", "fixed", {}, holes.id)], loads: [load("L1", "pressure", { ...intoTop, value: 1, units: "MPa" }, holes.id)] }, { step: "supports" });
    expect(list()[0]).toContain("Bolt holes (2 faces)");
    expect(list()[0]).toContain("2 faces: +Z planar face F1 (1 in²), Cylindrical hole wall F3 (3 in²)");
    act(() => app.selection.goToStep("loads"));
    expect(list()[0]).toContain("Bolt holes (2 faces)");
    fireEvent.click(button("Force"));
    takeFrom("Choose a face", "Bolt holes (2 faces)");
    expect(app.study().loads[1]).toMatchObject({ type: "force", selectionRef: holes.id });
    expect(app.study().loads[1]).not.toHaveProperty("selectionRefs");
    expect(screen.getByText("Named Bolt holes.")).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    // One face taken off leaves the others by themselves.
    fireEvent.click(button("Take +Z planar face F1 (645 mm²) off L2"));
    expect(app.study().loads[1]).toMatchObject({ selectionRef: "s-f3" });
    expect(app.status()).toContain("L2 no longer uses the name Bolt holes.");
    expect(app.study().namedSelections.find(({ id }) => id === holes.id)!.geometryRefs).toHaveLength(2);
  });

  test("marking a name before choosing the type uses it too, and says so", () => {
    const app = show({}, { step: "supports" });
    act(() => app.selection.useNamedSelection(holes.id));
    expect(asks("support")).toBe("On Bolt holes.");
    fireEvent.click(button("Fixed"));
    expect(app.study().constraints).toMatchObject([{ selectionRef: holes.id }]);
  });

  test("a face that is picked besides counts by itself", () => {
    const app = show({}, { step: "supports" });
    act(() => app.selection.useNamedSelection(holes.id));
    act(() => app.toggle(f2!));
    fireEvent.click(button("Fixed"));
    expect(app.study().constraints[0]).toMatchObject({ selectionRef: "s-f1", selectionRefs: ["s-f3", "s-f2"] });
  });
});

describe("load cases", () => {
  const cases = (...loadIds: string[][]) => loadIds.map((ids, index) => ({ id: `case-${index + 1}`, name: `Case ${index + 1}`, enabled: true, loadIds: ids }));
  const withCases = (...loadIds: string[][]) => studyWith({ loads: [load("L1", "force", down)], loadCases: cases(...loadIds) });
  const caseOf = (app: ReturnType<typeof showPart>, id: string) => (app.study() as { loadCases?: ReturnType<typeof cases> }).loadCases!.find(({ loadIds }) => loadIds.includes(id))!.id;

  test("are not asked for while there is only one", () => {
    showPart(withCases(["L1"]), { openEntry: L1 });
    expect(screen.queryByLabelText("Load case")).toBeNull();
  });

  test("a new load goes to the case that has none yet, and its form moves it", () => {
    const app = showPart(withCases(["L1"], []));
    act(() => app.pick(side));
    fireEvent.click(button("Force"));
    const [, added] = app.study().loads;
    expect(select("Load case").value).toBe("case-2");
    choose("Load case", "case-1");
    expect(caseOf(app, added!.id)).toBe("case-1");
    expect(app.status()).toBe("L2 moved to Case 1.");
    act(() => app.selection.goToStep("loads"));
    expect(list().map((row) => row.includes("· Case 1"))).toEqual([true, true]);
  });

  test("the same load may stand in two cases", () => {
    const app = showPart(withCases(["L1"], []));
    act(() => app.pick(top));
    fireEvent.click(button("Force"));
    enter("Force", "500");
    expect(app.study().loads.map(({ parameters }) => parameters.value)).toEqual([500, 500]);
    expect(app.study().loads.map(({ id }) => caseOf(app, id))).toEqual(["case-1", "case-2"]);
  });

  describe("the factors of a combination", () => {
    const summed = () => showPart(studyWith({
      loads: [load("L1", "force", down), load("L2", "force", down, "s-side")],
      loadCases: ["L1", "L2"].map((id) => ({ id: `case-${id}`, name: id === "L1" ? "dead" : "wind", enabled: true, loadIds: [id] })),
      loadCombinations: [{ id: "sum", name: "Sum", enabled: true, factors: [{ caseId: "case-L1", factor: 1 }, { caseId: "case-L2", factor: 1 }] }]
    }));
    const factors = (app: ReturnType<typeof showPart>) => (app.study() as Extract<Study, { type: "static_stress" }>).loadCombinations![0]!.factors.map(({ factor }) => factor);
    const wind = () => screen.getByRole<HTMLInputElement>("spinbutton", { name: "wind" });

    test("a minus sign typed first is not replaced by a zero", () => {
      const app = summed();
      // It was stored as 0 and the field rewritten to "0", so the digits typed next became a positive factor.
      fireEvent.change(wind(), { target: { value: "-" } });
      expect(wind().value).toBe("-");
      expect(app.steps()).toBe(0);
      fireEvent.change(wind(), { target: { value: "-1.5" } });
      fireEvent.blur(wind());
      expect(factors(app)).toEqual([1, -1.5]);
      expect(wind().value).toBe("-1.5");
    });

    test("no run starts with a factor that is only half typed", () => {
      const app = summed();
      fireEvent.change(wind(), { target: { value: "-" } });
      act(() => void expect(app.edits.commit()).toBe(false));
      expect(factors(app)).toEqual([1, 1]);
      fireEvent.change(wind(), { target: { value: "-0.5" } });
      act(() => void expect(app.edits.commit()).toBe(true));
      expect(factors(app)).toEqual([1, -0.5]);
    });
  });
});

describe("the panels follow the study, support and load registries", () => {
  test("each study type offers its own support and load types, and no others", () => {
    for (const analysis of STUDY_ANALYSIS_TYPES) {
      const { constraintTypes, loadTypes, terms } = STUDY_TYPES[analysis];
      showPart(studyWith({ type: analysis }), { step: "supports" });
      expect(typesOffered(terms.support)).toEqual(constraintTypes.map(entryTitle));
      cleanup();
      if (loadTypes.length) {
        showPart(studyWith({ type: analysis }));
        expect(typesOffered(terms.load)).toEqual(loadTypes.map(entryTitle));
        cleanup();
      }
    }
    // Two that are easy to mix up: a modal study has symmetry, but nothing that moves a face.
    expect(STUDY_TYPES.modal_analysis.constraintTypes).toContain("symmetry");
    expect(STUDY_TYPES.modal_analysis.constraintTypes).not.toContain("prescribed_displacement");
  });

  test("entries from a newer version are listed read-only, with Remove", () => {
    const newer = studyWith({ constraints: [support("NS 1", "bearing_support_v9" as never)], loads: [load("L1", "wind_v9" as never, {})] });
    const app = showPart(newer, { step: "supports" });
    expect(list()[0]).toContain("NS 1 · Not supported by this version (bearing_support_v9)");
    expect(list()[0]).toContain("Kept in the project file.");
    expect(screen.queryByRole("button", { name: /^NS 1/ })).toBeNull();
    fireEvent.click(button("Remove NS 1"));
    expect(app.study().constraints).toEqual([]);
    act(() => app.selection.goToStep("loads"));
    expect(list()[0]).toContain("L1 · Not supported by this version (wind_v9)");
    expect(screen.queryByRole("button", { name: /^L1/ })).toBeNull();
  });

  test("a study from a newer version shows its setup and offers nothing to add", () => {
    showPart(studyWith({ type: "crash_v9", constraints: [support("FS 1", "fixed")] }), { step: "supports" });
    expect(document.body.textContent).toContain("Made by a newer version of OpenFEA.");
    expect(list()[0]).toContain("FS 1 · Fixed support (X, Y, Z)");
    expect(screen.queryByRole("region", { name: /^Add a / })).toBeNull();
  });
});

describe("a click on Supports", () => {
  test("after 1.5 kN was typed for a load keeps it", () => {
    const app = showPart(studyWith({ constraints: [support("FS 1", "fixed", {}, "s-side")] }));
    act(() => app.pick(top));
    fireEvent.click(button("Force"));
    type("Force", "1.5 kN");
    act(() => app.selection.goToStep("supports"));
    expect(app.study().loads[0]!.parameters.value).toBe(1500);
    expect(app.entry(FS1)).toBeTruthy();
  });
});
