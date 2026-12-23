import { ProjectSchema, type DisplayFace, type Load, type Study, type StudyAnalysisType } from "@openfea/schema";
import { boundaryDefinition, loadColumns, missingQuantity, STUDY_TYPES } from "@openfea/study-core";
import { describe, expect, test } from "vitest";
import { addEntryToStudy, addFacesToEntry, changeEntryType, entryName, entryOf, entryTypeOptions, moveEntryToFace, moveLoadToCase, quantityAtArrow, removeEntryFromStudy, setDisplacementComponent, setEntryQuantity, setHeldComponents, setLoadDirection, setOpposingFace, setPayloadMass, toggleEntryFace, type EntryPlace, type EntryRef, type EntryType } from "./entryCommands";
import { setLoadFactor } from "./loadTable";
import { deriveStudyForType } from "./studyCommands";
import { sampleProject } from "./testSupport";

const { project, displayModel, study } = await sampleProject();
const face = (id: string) => displayModel.faces.find((item) => item.id === id)!;
const [web, base, top, rib] = [face("face-web-front"), face("face-base-bottom"), face("face-load-top"), face("face-rib-side")];
const on = (...faces: DisplayFace[]): EntryPlace => ({ faces, namedSelectionId: null, point: null, payloadObject: null });
const named: Study = { ...study, namedSelections: [...study.namedSelections, { ...study.namedSelections.find(({ id }) => id === "selection-web-face")!, id: "selection-named-1", name: "Mount" }] };
const thermal = deriveStudyForType(study, "steady_state_thermal", { id: "t", name: "T" });

type Result = ReturnType<typeof addEntryToStudy> | ReturnType<typeof setEntryQuantity>;

function done<Edit extends Result>(edit: Edit): Extract<Edit, { study: Study }> {
  if (!edit || !("study" in edit)) throw new Error(JSON.stringify(edit));
  return edit as Extract<Edit, { study: Study }>;
}

/** A study with one more entry, and that entry. */
function added(type: EntryType, place: EntryPlace = on(web), to: Study = study) {
  const { study: next, id, message } = done(addEntryToStudy(to, type, place, displayModel));
  const ref: EntryRef = { kind: next.loads.some((load) => load.id === id) ? "load" : "support", id };
  return { study: next, ref, message, entry: entryOf(next, ref)! };
}

const entryAfter = (edit: Result, ref: EntryRef) => entryOf(done(edit).study, ref)!;
const everyType = (Object.keys(STUDY_TYPES) as StudyAnalysisType[]).flatMap((analysis) => [...STUDY_TYPES[analysis].constraintTypes, ...STUDY_TYPES[analysis].loadTypes].map((type) => [analysis, type] as const));

describe("a new support or load", () => {
  test.each(everyType)("in %s, %s has a name, and no number that only the user knows", (analysis, type) => {
    const place = { ...on(type === "bearing_load" ? face("face-base-hole-1") : web), payloadObject: { id: "body", label: "Body", center: [0, 0, 0] as [number, number, number] } };
    const { study: next, entry, ref } = added(type, place, deriveStudyForType(study, analysis, { id: "s", name: "S" }));
    const { quantities } = boundaryDefinition(type);
    expect(missingQuantity(entry)).toEqual(quantities.find(({ defaultValue }) => defaultValue === undefined));
    for (const { key, defaultValue } of quantities) expect(entry.parameters[key]).toBe(defaultValue);
    expect(entry.parameters.label).toBe(entryName(next, ref));
    expect(ProjectSchema.safeParse({ ...project, studies: [next] }).success).toBe(true);
  });

  test("a support goes on every picked face, the one that was clicked first leading", () => {
    const { entry, message } = added("fixed", on(web, base));
    expect(entry).toMatchObject({ type: "fixed", selectionRef: "selection-web-face", selectionRefs: ["selection-base-face"], parameters: { label: "FS 2" } });
    expect(message).toBe("FS 2 fixed support added on 2 faces.");
  });

  test("a temperature keeps the additional faces it was added to", () => {
    // They used to be dropped, so only the first face was held at the temperature.
    expect(added("prescribed_temperature", on(web, base), thermal).entry).toMatchObject({ selectionRefs: ["selection-base-face"], parameters: { units: "°C" } });
  });

  test("on a face that is held already is refused, and says by what", () => {
    const { study: held } = added("fixed", { ...on(web), namedSelectionId: "selection-named-1" }, named);
    expect(held.constraints.at(-1)?.selectionRef).toBe("selection-named-1");
    expect(addEntryToStudy(held, "symmetry", on(web), displayModel)).toEqual({ rejected: "FS 2 already acts here. Click it to change it." });
  });

  test("a second displacement on the same face goes along another axis", () => {
    const first = added("prescribed_displacement");
    const second = added("prescribed_displacement", on(web), first.study);
    expect([first.entry.parameters.component, second.entry.parameters.component]).toEqual(["z", "x"]);
    expect(setDisplacementComponent(second.study, second.ref, "z", displayModel)).toEqual({ rejected: "PD 1 already acts here. Click it to change it." });
  });

  test("a name that was marked is what it acts on", () => {
    expect(added("pressure", { ...on(web), namedSelectionId: "selection-named-1" }, named).entry.selectionRef).toBe("selection-named-1");
  });

  test("one that waits there for its number is opened instead of made again", () => {
    const { study: waiting, ref } = added("force");
    expect(addEntryToStudy(waiting, "force", on(web), displayModel)).toEqual({ opens: ref.id });
    expect(addEntryToStudy(waiting, "pressure", on(web), displayModel)).toHaveProperty("id");
    const typed = done(setEntryQuantity(waiting, ref, "value", 5, "SI")).study;
    expect(addEntryToStudy(typed, "force", on(web), displayModel)).toHaveProperty("id");
  });

  test("a load joins the first load case, or the one that waits for its first load, and leaves it when removed", () => {
    const { study: next, entry, ref } = added("force");
    expect(entry.parameters).toMatchObject({ units: "N", direction: [0, -1, 0], directionMode: "-Z" });
    expect(next.loadCases?.[0]?.loadIds).toEqual([study.loads[0]!.id, entry.id]);
    expect(done(removeEntryFromStudy(next, ref)).study.loadCases?.[0]?.loadIds).toEqual([study.loads[0]!.id]);
    const cases = (...loadIds: string[][]) => ({ ...study, loadCases: loadIds.map((ids, index) => ({ id: `case-${index}`, name: `Case ${index}`, enabled: true, loadIds: ids })) }) as Study;
    const sizes = ({ study: { loadCases } }: { study: Study }) => loadCases!.map(({ loadIds }) => loadIds.length);
    expect(sizes(added("force", on(web), cases(["load-force"], [])))).toEqual([1, 1]);
    expect(sizes(added("force", on(web), cases([], [])))).toEqual([1, 0]);
  });

  test("in a table with factors a load joins and leaves its load case the same way", () => {
    const first = study.loads[0]!.id;
    const factored = done(setLoadFactor(study, study.loadCases![0]!.id, first, 2)).study;
    const { study: next, ref } = added("pressure", on(web), factored);
    const factors = (of: Study) => loadColumns(of).map((column) => [...column.factors]);
    expect(factors(next)).toEqual([[[first, 2], [ref.id, 1]]]);
    expect(ProjectSchema.safeParse({ ...project, studies: [next] }).success).toBe(true);
    const { study: left } = done(removeEntryFromStudy(next, { kind: "load", id: first }));
    expect(factors(left)).toEqual([[[ref.id, 1]]]);
    expect(left.loadCases!.map(({ loadIds }) => loadIds)).toEqual([[ref.id]]);
  });

  test("a load on a face the study has no selection for keeps the additional faces", () => {
    // The additional faces used to be lost whenever the first face was new to the study.
    const bare: Study = { ...study, namedSelections: study.namedSelections.filter(({ id }) => id !== "selection-face-rib-side") };
    const { study: next, entry } = added("pressure", on(rib, base), bare);
    expect(entry.selectionRefs).toEqual(["selection-base-face"]);
    expect(ProjectSchema.safeParse({ ...project, studies: [next] }).success).toBe(true);
  });

  test("only a load that has a direction stores one", () => {
    expect(added("force").entry.parameters).toHaveProperty("direction");
    expect(added("temperature").entry.parameters).toMatchObject({ units: "°C", referenceTemperature: 20 });
    expect(added("temperature").entry.parameters).not.toHaveProperty("direction");
  });

  test("a thermal study gets a heat load and no load cases", () => {
    const { study: next, entry } = added("heat_flux", on(web), thermal);
    expect(entry.parameters.units).toBe("W/m²");
    expect(next.loadCases ?? []).toEqual([]);
  });

  test("a payload weighs what its volume of steel does, and waits for a mass where its volume is not known", () => {
    const payload = { id: "payload-1", label: "Payload part", center: [1, 2, 3] as [number, number, number], volumeM3: 0.001, volumeSource: "mesh" as const, volumeStatus: "available" as const };
    const { study: carrying, entry, ref } = added("gravity", { ...on(), payloadObject: payload });
    expect(entry.parameters).toMatchObject({ value: expect.closeTo(7.85, 9), units: "kg", payloadMassMode: "material", payloadMaterialId: "payload-steel", payloadVolumeM3: 0.001, applicationPoint: [1, 2, 3], payloadObject: { id: "payload-1" } });
    expect(quantityAtArrow(entry)).toBeUndefined();
    // Its weight would count twice.
    expect(addEntryToStudy(carrying, "gravity", { ...on(), payloadObject: payload }, displayModel)).toEqual({ opens: ref.id });
    const { entry: unknown } = added("gravity", { ...on(), payloadObject: { ...payload, volumeM3: undefined } });
    expect(unknown.parameters).toMatchObject({ payloadMassMode: "manual" });
    expect(missingQuantity(unknown)?.label).toBe("Payload mass");
  });

  test("a payload of an older file, which holds the volume only with its object, keeps its mass", () => {
    const { study: carrying, entry, ref } = added("gravity", { ...on(), payloadObject: { id: "payload-1", label: "Payload part", center: [1, 2, 3], volumeM3: 0.001, volumeSource: "mesh", volumeStatus: "available" } });
    const { payloadVolumeM3: _volume, payloadMassMode: _mode, ...parameters } = entry.parameters;
    const older = { ...carrying, loads: carrying.loads.map((load) => (load.id === ref.id ? { ...load, parameters } : load)) } as Study;
    expect(quantityAtArrow(entryOf(older, ref)!)).toBeUndefined();
    // It used to weigh nothing.
    expect(entryAfter(setPayloadMass(older, ref, "payload-aluminum-6061", "material"), ref).parameters.value).toBeCloseTo(2.7, 6);
  });

  test("a remote force acts at the picked point, in the solver's units", () => {
    expect(added("remote_force", { ...on(web), point: [4, 5, 6] }).entry.parameters).toMatchObject({ units: "N", remotePoint: [4, 5, 6], applicationPoint: [4, 5, 6] });
    expect(added("volume_force").entry.parameters.units).toBe("N/m^3");
  });

  test("the second picked face is what a bolt preload pulls against", () => {
    const { study: next, ref, entry } = added("bolt_preload", on(web, base));
    expect(entry).toMatchObject({ selectionRef: "selection-web-face", parameters: { secondarySelectionRef: "selection-base-face" } });
    expect(entry).not.toHaveProperty("selectionRefs");
    expect(setOpposingFace(next, ref, web)).toEqual({ rejected: `L2 already acts on ${web.label}. The opposing face has to be another one.` });
    expect(entryAfter(toggleEntryFace(next, ref, top, displayModel), ref).parameters.secondarySelectionRef).toBe("selection-load-face");
  });
});

describe("a number", () => {
  const { study: loaded, ref } = added("pressure");

  test("is stored in the unit of its kind, and reported in the project's", () => {
    const edit = done(setEntryQuantity(loaded, ref, "value", 100, "US"));
    expect(entryOf(edit.study, ref)?.parameters).toMatchObject({ value: 100, units: "kPa" });
    expect(edit.message).toBe("L2 pressure set to 14.5 psi.");
  });

  test("that is stored already changes nothing, also where an older file has it in another unit", () => {
    const older: Study = { ...loaded, loads: loaded.loads.map((load) => (load.id === ref.id ? { ...load, parameters: { ...load.parameters, value: 1, units: "MPa" } } : load)) };
    expect(setEntryQuantity(older, ref, "value", 1000, "SI")).toBeNull();
    expect(entryAfter(setEntryQuantity(older, ref, "value", 2000, "SI"), ref).parameters).toMatchObject({ value: 2000, units: "kPa" });
  });

  test("that the entry cannot have is refused in words", () => {
    expect(setEntryQuantity(loaded, ref, "value", -5, "SI")).toEqual({ rejected: expect.stringMatching(/above zero|greater than zero|positive/i) });
    const elastic = added("elastic_support");
    // The other number is missing, which is no fault of this one.
    expect(setEntryQuantity(elastic.study, elastic.ref, "normalStiffness", 1e9, "SI")).toHaveProperty("study");
    expect(setEntryQuantity(elastic.study, elastic.ref, "normalStiffness", -1, "SI")).toHaveProperty("rejected");
  });
});

describe("a choice that is made already changes nothing", () => {
  const loaded = added("force");
  const held = added("fixed");

  test.each<[string, () => Result]>([
    ["the direction", () => setLoadDirection(loaded.study, loaded.ref, "-Z", displayModel)],
    ["the held directions", () => setHeldComponents(held.study, held.ref, ["x", "y", "z"], "all directions")],
    ["the type", () => changeEntryType(loaded.study, loaded.ref, "force", displayModel)],
    ["the load case", () => moveLoadToCase(loaded.study, loaded.ref.id, loaded.study.loadCases![0]!.id)],
    ["the face", () => moveEntryToFace(loaded.study, loaded.ref, web, displayModel)],
    ["a face it has", () => addFacesToEntry(loaded.study, loaded.ref, [web], displayModel)]
  ])("%s", (_what, change) => expect(change()).toBeNull());
});

test("a fixed support that holds only some directions lists them, and none when it holds all", () => {
  const { study: held, ref } = added("fixed");
  const partly = done(setHeldComponents(held, ref, ["z"], "Y"));
  expect(entryOf(partly.study, ref)?.parameters).toEqual({ label: "FS 2", components: ["z"] });
  expect(partly.message).toBe("FS 2 holds Y.");
  expect(entryAfter(setHeldComponents(partly.study, ref, ["x", "y", "z"], "all directions"), ref).parameters).toEqual({ label: "FS 2" });
});

describe("another face", () => {
  test("a support that moves to a face without a selection makes one", () => {
    const bare: Study = { ...study, namedSelections: study.namedSelections.filter(({ id }) => id !== "selection-face-rib-side") };
    const { study: next, message } = done(moveEntryToFace(bare, { kind: "support", id: bare.constraints[0]!.id }, rib, displayModel));
    const selection = next.namedSelections.find(({ id }) => id === next.constraints[0]?.selectionRef);
    expect(selection?.geometryRefs[0]?.entityId).toBe("face-rib-side");
    expect(message).toBe(`FS 1 moved to ${rib.label}.`);
    expect(bare.namedSelections).not.toContain(selection);
  });

  test("a load takes its arrow along, but not the point of a remote force", () => {
    const { study: next, ref } = added("remote_force", { ...on(web), point: [4, 5, 6] });
    const target = { ...rib, center: [7, 8, 9] as [number, number, number] };
    const model = { ...displayModel, faces: displayModel.faces.map((item) => (item.id === rib.id ? target : item)) };
    expect(entryAfter(moveEntryToFace(next, ref, target, model), ref)).toMatchObject({ selectionRef: expect.not.stringContaining("web"), parameters: { applicationPoint: [7, 8, 9], remotePoint: [4, 5, 6] } });
  });

  test("the other faces of a load stay, and the message says so", () => {
    const load: Load = { ...study.loads[0]!, selectionRefs: ["selection-base-face"] };
    const { study: next, message } = done(moveEntryToFace({ ...study, loads: [load] }, { kind: "load", id: load.id }, web, displayModel));
    expect(next.loads[0]).toEqual({ ...load, selectionRef: "selection-web-face" });
    expect(message).toBe(`L1 moved to ${web.label}; the other face stays.`);
  });

  test("a side of the face turns with it, a typed or global direction does not", () => {
    const moved = (load: { study: Study; ref: EntryRef }) => entryAfter(moveEntryToFace(load.study, load.ref, top, displayModel), load.ref).parameters;
    const pressure = added("pressure");
    expect(moved(pressure)).toMatchObject({ direction: [0, -1, 0], directionMode: "Opposite normal" });
    const suction = done(setLoadDirection(pressure.study, pressure.ref, "Normal", displayModel)).study;
    expect(moved({ ...pressure, study: suction })).toMatchObject({ direction: [0, 1, 0], directionMode: "Normal" });
    const force = added("force");
    expect(moved({ ...force, study: done(setLoadDirection(force.study, force.ref, "+X", displayModel)).study })).toMatchObject({ direction: [1, 0, 0], directionMode: "+X" });
    expect(moved({ ...force, study: done(setLoadDirection(force.study, force.ref, [0, 0, -2], displayModel)).study })).toMatchObject({ directionMode: "XYZ" });
  });

  test("a click with Ctrl adds a face and takes it off again, but not the last one", () => {
    const force = added("force");
    const both = done(toggleEntryFace(force.study, force.ref, base, displayModel));
    expect(both.message).toBe(`${base.label} added to L2.`);
    expect(entryOf(both.study, force.ref)).toMatchObject({ selectionRef: "selection-web-face", selectionRefs: ["selection-base-face"] });
    const one = done(toggleEntryFace(both.study, force.ref, web, displayModel));
    expect(one.message).toBe(`${web.label} taken off L2.`);
    // The arrow goes to the face that is left.
    expect(entryOf(one.study, force.ref)).toMatchObject({ selectionRef: "selection-base-face" });
    expect(entryOf(one.study, force.ref)).not.toHaveProperty("selectionRefs");
    expect(toggleEntryFace(one.study, force.ref, base, displayModel)).toEqual({ rejected: "L2 needs at least one face. Remove L2, or click another face to move it there." });
  });

  test("a face taken off a name leaves the name as it is", () => {
    const group = { ...named.namedSelections.at(-1)!, geometryRefs: [web, base].map(({ id, label }) => ({ bodyId: "body-bracket", entityType: "face" as const, entityId: id, label })) };
    const grouped = added("fixed", { ...on(web), namedSelectionId: group.id }, { ...named, namedSelections: [...study.namedSelections, group], constraints: [] });
    expect(grouped.entry.selectionRef).toBe(group.id);
    const next = done(toggleEntryFace(grouped.study, grouped.ref, web, displayModel));
    expect(entryOf(next.study, grouped.ref)?.selectionRef).toBe("selection-base-face");
    expect(next.study.namedSelections).toContainEqual(group);
    expect(next.message).toBe(`${web.label} taken off FS 1. FS 1 no longer uses the name Mount.`);
  });

  test("a face that another support holds is refused", () => {
    const { study: next, ref } = added("fixed");
    expect(moveEntryToFace(next, ref, face("face-base-left"), displayModel)).toEqual({ rejected: "FS 1 already acts here. Click it to change it." });
  });

  test("a bearing load leaves the rest of its hole behind, and needs a hole or a pin", () => {
    const [first, second] = [face("face-base-hole-1"), face("face-base-hole-2")];
    const { study: next, ref } = added("bearing_load", on(first));
    const both = { ...next, loads: next.loads.map((load) => (load.id === ref.id ? { ...load, selectionRefs: ["selection-other-half"] } : load)) };
    const moved = done(moveEntryToFace(both, ref, second, displayModel));
    expect(entryOf(moved.study, ref)).not.toHaveProperty("selectionRefs");
    expect(moved.message).toBe(`L2 moved to ${second.label}.`);
    expect(moveEntryToFace(next, ref, web, displayModel)).toEqual({ rejected: "A bearing load needs a round hole or a round pin. Pick the inside of a hole or the outside of a pin." });
  });
});

describe("another type", () => {
  const typed = (type: EntryType, key: string, value: number, place = on(web), to = study) => {
    const entry = added(type, place, to);
    return { ...entry, study: done(setEntryQuantity(entry.study, entry.ref, key, value, "SI")).study };
  };

  test("keeps the number only where it means the same", () => {
    const force = typed("force", "value", 500);
    expect(entryAfter(changeEntryType(force.study, force.ref, "remote_force", displayModel), force.ref).parameters).toMatchObject({ value: 500, units: "N" });
    const pressure = done(changeEntryType(force.study, force.ref, "pressure", displayModel));
    // 500 N used to become 500 kPa.
    expect(entryOf(pressure.study, force.ref)?.parameters).not.toHaveProperty("value");
    expect(pressure.message).toBe("L2 changed to pressure. Type its pressure.");
    expect(done(changeEntryType(pressure.study, force.ref, "surface_traction", displayModel)).study.loads.at(-1)).toMatchObject({ type: "surface_traction", parameters: { units: "kPa" } });
  });

  test("keeps its faces, its name and what else the new type has", () => {
    const force = typed("force", "value", 500, on(web, base));
    const pressure = entryAfter(changeEntryType(force.study, force.ref, "pressure", displayModel), force.ref);
    expect(pressure).toMatchObject({ selectionRef: "selection-web-face", selectionRefs: ["selection-base-face"], parameters: { label: "L2", directionMode: "Opposite normal" } });
    // A preload has one face, and what is taken off is said.
    const preload = done(changeEntryType(force.study, force.ref, "bolt_preload", displayModel));
    expect(entryOf(preload.study, force.ref)).not.toHaveProperty("selectionRefs");
    expect(preload.message).toBe(`L2 changed to bolt preload. It acts on one face, so ${base.label} was taken off.`);
    const three = typed("force", "value", 500, on(web, base, top));
    expect(done(changeEntryType(three.study, three.ref, "bolt_preload", displayModel)).message).toBe("L2 changed to bolt preload. It acts on one face, so 2 others were taken off.");
  });

  test("a convection made of a temperature asks for its coefficient", () => {
    const warm = typed("prescribed_temperature", "value", 80, on(web), thermal);
    const cooled = entryAfter(changeEntryType(warm.study, warm.ref, "convection", displayModel), warm.ref);
    expect(missingQuantity(cooled)?.label).toBe("Heat transfer coefficient");
  });

  test("offers what can act where the entry is", () => {
    const at = (entry: { study: Study; ref: EntryRef }) => entryTypeOptions(entry.study, entry.ref, displayModel);
    expect(at(added("force"))).toEqual(["force", "pressure", "surface_traction", "remote_force", "bolt_preload"]);
    expect(at(added("force", on(face("face-base-hole-1"))))).toContain("bearing_load");
    expect(at(added("temperature"))).toEqual(["volume_force", "temperature"]);
    expect(at(added("heat_flux", on(web), thermal))).toEqual(["heat_flux"]);
    const carried = added("gravity", { ...on(web), payloadObject: { id: "body", label: "Body", center: [0, 0, 0] } });
    // Payload mass used to be missing here, so the list showed a force.
    expect(at(carried)).toContain("gravity");
  });
});
