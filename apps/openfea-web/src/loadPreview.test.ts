import { describe, expect, test } from "vitest";
import type { DisplayFace, DisplayModel, Load, NamedSelection, Study } from "@openfea/schema";
import { componentsForFields, createViewerLoadMarkers, directionChoiceForVector, directionChoiceText, directionLabelForVector, directionParametersFor, directionVectorFor, loadMagnitudeError, loadMarkerFromLoad, loadMarkerViewportPresentation, payloadObjectForLoad, storedDirectionText, typedLoadDirection, unitsForLoadType } from "./loadPreview";
import type { ViewerLoadMarker } from "./workspaceViewTypes";

const labelOf = (marker: ViewerLoadMarker) => {
  const { name, text } = loadMarkerViewportPresentation(marker);
  return `${name} ${text}`;
};

test("labels thermal inputs as heat rather than force in viewer and report captures", () => {
  const marker = { id: "heat", faceId: "face", value: 10, units: "W/m²", direction: [0, 0, -1] as [number, number, number], directionLabel: "-Z", labelIndex: 0, stackIndex: 0 };
  expect(labelOf({ ...marker, type: "heat_flux" })).toBe("L1 Heat flux 10 W/m²");
  expect(labelOf({ ...marker, type: "heat_generation", units: "W/m³" })).toBe("L1 Heat generation 10 W/m³");
  // Face-relative directions read in words on the canvas; the stored label is unchanged.
  expect(labelOf({ ...marker, type: "force", units: "N", directionLabel: "Opposite normal" })).toBe("L1 F 10 N into face");
  expect(labelOf({ ...marker, type: "force", units: "N", directionLabel: "Normal" })).toBe("L1 F 10 N out of face");
});

test("over a result a label leaves the direction to the arrow and gives the factor of its case", () => {
  const marker = { id: "a", faceId: "f", type: "force", value: 1000, units: "N", direction: [1, 0, 0], directionLabel: "+X", labelIndex: 0, stackIndex: 0 } as const;
  const textAt = (factor?: number) => labelOf({ ...marker, direction: [1, 0, 0], factor });
  expect([undefined, 1, 1.35].map(textAt)).toEqual(["L1 F 1,000 N +X", "L1 1,000 N", "L1 1,000 N × 1.35"]);
  // The arrow of a reversed load is turned round. A load without an arrow keeps the minus.
  expect([-1, -1.5].map(textAt)).toEqual(["L1 1,000 N, reversed", "L1 1,000 N × 1.5, reversed"]);
  expect(labelOf({ ...marker, type: "gravity", value: 2, units: "kg", direction: [0, 0, -1], factor: -1.5 })).toBe("L1 2 kg × -1.5");
  // A light mass or a weak force is not rounded to nothing.
  expect([1.447, 0.04].map((value) => labelOf({ ...marker, direction: [1, 0, 0], value, factor: 1 }))).toEqual(["L1 1.447 N", "L1 0.04 N"]);
});

const face: DisplayFace = {
  id: "face-side",
  label: "Side face",
  color: "#fff",
  center: [1, 2, 3],
  normal: [0, 0, 1],
  stressValue: 0
};

const selection: NamedSelection = {
  id: "selection-side",
  name: "Side face",
  entityType: "face",
  geometryRefs: [{ bodyId: "body-1", entityType: "face", entityId: "face-side", label: "Side face" }],
  fingerprint: "side"
};

const secondSelection: NamedSelection = {
  id: "selection-back",
  name: "Back face",
  entityType: "face",
  geometryRefs: [{ bodyId: "body-1", entityType: "face", entityId: "face-back", label: "Back face" }],
  fingerprint: "back"
};

const study = {
  loads: [],
  namedSelections: [selection, secondSelection]
} as unknown as Study;

const legacySampleDisplayModel: DisplayModel = {
  id: "display-sample",
  name: "Legacy sample",
  bodyCount: 1,
  faces: [face]
};

describe("load preview helpers", () => {
  test("maps direction labels to saved vectors", () => {
    expect(directionVectorFor("-Y", face)).toEqual([0, -1, 0]);
    expect(directionVectorFor("+X", face)).toEqual([1, 0, 0]);
    expect(directionVectorFor("+Z", face)).toEqual([0, 0, 1]);
    expect(directionVectorFor("-Z", face)).toEqual([0, 0, -1]);
    expect(directionVectorFor("Normal", face)).toEqual([0, 0, 1]);
    expect(directionVectorFor("Opposite normal", face)).toEqual([0, 0, -1]);
  });

  test("recognizes face-normal and opposite-face-normal vectors", () => {
    expect(directionLabelForVector([0, 0, 1], undefined, face)).toBe("Normal");
    expect(directionLabelForVector([0, 0, -1], undefined, face)).toBe("Opposite normal");
  });

  test("derives the displayed direction from the solved vector instead of untrusted directionMode", () => {
    const load = {
      id: "load-global-z",
      type: "force",
      selectionRef: "selection-side",
      parameters: { value: 100, direction: [0, 0, -1], directionMode: "-Z" },
      status: "complete"
    } as Load;

    expect(directionLabelForVector(load.parameters.direction, undefined, face)).toBe("Opposite normal");
  });

  test("maps viewer global directions through legacy sample orientation when saving", () => {
    expect(directionVectorFor("-Z", face, legacySampleDisplayModel)).toEqual([0, -1, 0]);
    expect(directionLabelForVector([0, -1, 0], legacySampleDisplayModel)).toBe("-Z");
  });

  test("only the direction of typed components counts, however large or small they are", () => {
    for (const size of [1e200, 1e155, 1e-200, 1e-310]) {
      expect(directionVectorFor([size, 0, 0], face)).toEqual([1, 0, 0]);
      directionVectorFor([0, 3 * size, -4 * size], face).forEach((value, axis) => expect(value).toBeCloseTo([0, 0.6, -0.8][axis]!, 9));
    }
    expect(directionVectorFor([0, 0, 0], face)).toEqual([0, 0, 0]);
  });

  test("names the side of a pressure on the wall of a whole hole, which has no direction of its own", () => {
    const bore = { ...face, normal: [0, 0, 0] as [number, number, number] };
    const stored = (choice: "Normal" | "Opposite normal") => ({ id: "load-bore", type: "pressure", selectionRef: "selection-side", parameters: { value: 100, units: "kPa", ...directionParametersFor(choice, bore) }, status: "complete" } as Load);
    expect(storedDirectionText(stored("Opposite normal"), undefined, bore)).toBe("Opposite normal");
    expect(storedDirectionText(stored("Normal"), undefined, bore)).toBe("Normal");
    expect(labelOf(loadMarkerFromLoad(stored("Opposite normal"), study, 0)!)).toBe("L1 P 100 kPa into face");
    // Without a stored side the solver presses into the face.
    expect(storedDirectionText({ parameters: { direction: [0, 0, 0] } }, undefined, bore)).toBe("Opposite normal");
  });

  test("keeps typed components in the global axes, and never calls them a side of the face", () => {
    const stored = directionVectorFor([3, 0, -4], face, legacySampleDisplayModel);
    // Global -Z is the sample's own -Y.
    expect(stored.map((component) => Number(component.toFixed(12)))).toEqual([0.6, -0.8, 0]);
    expect(directionLabelForVector(stored, legacySampleDisplayModel, face)).toBeNull();
    const shown = directionChoiceForVector(stored, legacySampleDisplayModel, face);
    expect(directionChoiceText(shown)).toBe("(0.6, 0, -0.8)");
    expect(directionParametersFor([0, 2, 0], face)).toEqual({ direction: [0, 1, 0], directionMode: "XYZ" });
    expect(directionParametersFor("-Z", face)).toEqual({ direction: [0, 0, -1], directionMode: "-Z" });
  });

  test("knows typed components from a side of the face that they match", () => {
    const parameters = directionParametersFor([0, 0, -2], face, legacySampleDisplayModel);
    expect(parameters).toEqual({ direction: [0, -1, 0], directionMode: "XYZ" });
    expect(typedLoadDirection({ parameters }, legacySampleDisplayModel)).toEqual([0, 0, -1]);
    // A load that does not say how its direction was given may follow its face, as the samples do.
    expect(typedLoadDirection({ parameters: { direction: [0, 0, -1] } })).toBeNull();
    expect(typedLoadDirection({ parameters: { direction: [0, 0, -1], directionMode: "-Z" } })).toBeNull();
  });

  test("shows a stored direction with its largest component at 1", () => {
    expect(componentsForFields(directionVectorFor([1, 0, -1], face))).toEqual([1, 0, -1]);
    expect(componentsForFields(directionVectorFor([-3, 1.5, 0], face))).toEqual([-1, 0.5, 0]);
    expect(componentsForFields([0, 0, 0])).toEqual([0, 0, 0]);
  });

  test("uses a picked face point for saved load markers", () => {
    const point: [number, number, number] = [1.2, 2.1, 3.05];
    const load: Load = {
      id: "load-point",
      type: "force",
      selectionRef: "selection-side",
      parameters: { value: 500, units: "N", direction: [0, 0, -1], applicationPoint: point },
      status: "complete"
    };

    expect(loadMarkerFromLoad(load, study, 0)?.point).toEqual(point);
  });

  test("reads payload object metadata for mass loads", () => {
    const load: Load = {
      id: "load-payload",
      type: "gravity",
      selectionRef: "selection-side",
      parameters: {
        value: 5,
        units: "kg",
        direction: [0, 0, -1],
        payloadObject: { id: "part-1", label: "Payload part", center: [1, 2, 3] }
      },
      status: "complete"
    };

    expect(payloadObjectForLoad(load)).toEqual({ id: "part-1", label: "Payload part", center: [1, 2, 3] });
  });

  test("rejects payload labels that exceed the viewport text budget", () => {
    const load: Load = {
      id: "load-payload",
      type: "gravity",
      selectionRef: "selection-side",
      parameters: {
        value: 5,
        units: "kg",
        direction: [0, 0, -1],
        payloadObject: { id: "part-1", label: "x".repeat(129), center: [1, 2, 3] }
      },
      status: "complete"
    };

    expect(payloadObjectForLoad(load)).toBeUndefined();
  });

  test("uses payload object center for gravity load markers when no point is saved", () => {
    const load: Load = {
      id: "load-payload",
      type: "gravity",
      selectionRef: "selection-side",
      parameters: {
        value: 5,
        units: "kg",
        direction: [0, 0, -1],
        payloadObject: { id: "rod-1", label: "Rod 1", center: [1.25, 2.5, 3.75] }
      },
      status: "complete"
    };

    expect(loadMarkerFromLoad(load, study, 0)?.point).toEqual([1.25, 2.5, 3.75]);
  });

  test("presents applied payload mass markers as load labels without arrows", () => {
    const load: Load = {
      id: "load-payload",
      type: "gravity",
      selectionRef: "selection-side",
      parameters: {
        value: 5,
        units: "kg",
        direction: [0, 0, -1],
        payloadObject: { id: "rod-1", label: "Part 2", center: [1.25, 2.5, 3.75] }
      },
      status: "complete"
    };
    const marker = loadMarkerFromLoad(load, study, 0);

    expect(marker?.payloadObject?.label).toBe("Part 2");
    expect(marker && loadMarkerViewportPresentation(marker)).toEqual({
      name: "L1",
      text: "Part 2",
      showArrow: false,
      showRing: true
    });
  });

  test("treats gravity loads as payload mass inputs", () => {
    expect(unitsForLoadType("gravity")).toBe("kg");
    const load: Load = {
      id: "load-gravity",
      type: "gravity",
      selectionRef: "selection-side",
      parameters: { value: 10, units: "kg", direction: [0, 0, -1] },
      status: "complete"
    };

    expect(loadMarkerFromLoad(load, study, 0)).toMatchObject({
      type: "gravity",
      value: 10,
      units: "kg",
      direction: [0, 0, -1]
    });
  });

  test("uses canonical UI units for advanced distributed loads", () => {
    expect(unitsForLoadType("surface_traction")).toBe("kPa");
    expect(unitsForLoadType("volume_force")).toBe("N/m^3");
    expect(unitsForLoadType("remote_force")).toBe("N");
    expect(unitsForLoadType("bolt_preload")).toBe("N");
  });

  test("places a remote-force marker at its explicit remote point", () => {
    const load: Load = {
      id: "remote",
      type: "remote_force",
      selectionRef: "selection-side",
      parameters: { value: 500, units: "N", direction: [0, 0, -1], applicationPoint: [1, 2, 3], remotePoint: [4, 5, 6] },
      status: "complete"
    };

    expect(loadMarkerFromLoad(load, study, 0)?.point).toEqual([4, 5, 6]);
  });

  test("does not create an unsaved marker for the selected load face", () => {
    const markers = createViewerLoadMarkers({
      study
    });

    expect(markers).toEqual([]);
  });

  test("creates a lightweight preview marker for a selected load point", () => {
    const point: [number, number, number] = [1.2, 2.1, 3.05];
    const draftLoad: Load = {
      id: "draft-load",
      type: "force",
      selectionRef: "selection-side",
      parameters: { value: 500, units: "N", direction: [0, 0, -1], applicationPoint: point },
      status: "complete"
    };

    const markers = createViewerLoadMarkers({
      study,
      draftLoadPreview: { load: draftLoad, selection }
    });

    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({
      id: "draft-load",
      faceId: "face-side",
      point,
      preview: true,
      labelIndex: 0,
      stackIndex: 0
    });
  });

  test("numbers unsaved draft markers after saved loads without changing saved marker labels", () => {
    const savedLoad: Load = {
      id: "load-1",
      type: "force",
      selectionRef: "selection-side",
      parameters: { value: 500, units: "N", direction: [0, 0, -1] },
      status: "complete"
    };
    const draftLoad: Load = {
      id: "draft-load",
      type: "pressure",
      selectionRef: "selection-back",
      parameters: { value: 100, units: "kPa", direction: [1, 0, 0], applicationPoint: [2, 3, 4] },
      status: "complete"
    };

    const markers = createViewerLoadMarkers({
      study: { ...study, loads: [savedLoad] } as unknown as Study,
      draftLoadPreview: { load: draftLoad, selection: secondSelection }
    });

    expect(markers.map(labelOf)).toEqual(["L1 F 500 N -Z", "L2 P 100 kPa +X"]);
    expect(markers[1]).toMatchObject({
      id: "draft-load",
      faceId: "face-back",
      preview: true,
      labelIndex: 1,
      stackIndex: 0
    });
  });

  test("creates preview marker display from draft load inputs", () => {
    const draftLoad: Load = {
      id: "draft-load",
      type: "pressure",
      selectionRef: "selection-side",
      parameters: { value: 250, units: "kPa", direction: [0, 1, 0], applicationPoint: [1, 2, 3] },
      status: "complete"
    };

    const markers = createViewerLoadMarkers({
      study,
      draftLoadPreview: { load: draftLoad, selection }
    });

    expect(markers).toHaveLength(1);
    expect(markers[0]?.preview).toBe(true);
    expect(markers[0]?.point).toEqual([1, 2, 3]);
  });

  test("does not create an unsaved draft marker without a valid draft selection", () => {
    const draftLoad: Load = {
      id: "draft-load",
      type: "force",
      selectionRef: "missing-selection",
      parameters: { value: 500, units: "N", direction: [0, 0, -1], applicationPoint: [1, 2, 3] },
      status: "complete"
    };

    const markers = createViewerLoadMarkers({
      study,
      draftLoadPreview: { load: draftLoad, selection: undefined }
    });

    expect(markers).toEqual([]);
  });

  test("reads saved load direction and label for existing markers", () => {
    const load: Load = {
      id: "load-1",
      type: "force",
      selectionRef: "selection-side",
      parameters: { value: 500, units: "N", direction: [1, 0, 0] },
      status: "complete"
    };

    expect(loadMarkerFromLoad(load, study, 0)).toEqual({
      id: "load-1",
      faceId: "face-side",
      point: undefined,
      type: "force",
      value: 500,
      units: "N",
      direction: [1, 0, 0],
      directionLabel: "+X",
      labelIndex: 0,
      stackIndex: 0
    });
    expect(directionLabelForVector(load.parameters.direction)).toBe("+X");
  });

  test("reads saved Z load directions", () => {
    const load: Load = {
      id: "load-z",
      type: "force",
      selectionRef: "selection-side",
      parameters: { value: 250, units: "N", direction: [0, 0, -1] },
      status: "complete"
    };

    expect(loadMarkerFromLoad(load, study, 0)?.directionLabel).toBe("-Z");
    expect(directionLabelForVector(load.parameters.direction)).toBe("-Z");
  });

  test("keeps an opposite-normal load labeled against its selected face", () => {
    const load: Load = {
      id: "load-opposite-normal",
      type: "force",
      selectionRef: "selection-side",
      parameters: { value: 250, units: "N", direction: [0, 0, -1] },
      status: "complete"
    };

    expect(loadMarkerFromLoad(load, study, 0, false, legacySampleDisplayModel)?.directionLabel).toBe("Opposite normal");
    expect(directionLabelForVector(load.parameters.direction, legacySampleDisplayModel, face)).toBe("Opposite normal");
  });

  test("labels legacy sample model-space directions by viewer global axes", () => {
    const load: Load = {
      id: "load-legacy-z",
      type: "force",
      selectionRef: "selection-side",
      parameters: { value: 250, units: "N", direction: [0, -1, 0] },
      status: "complete"
    };

    const marker = loadMarkerFromLoad(load, study, 0, false, legacySampleDisplayModel);

    expect(marker?.direction).toEqual([0, -1, 0]);
    expect(marker?.directionLabel).toBe("-Z");
    expect(directionLabelForVector(load.parameters.direction, legacySampleDisplayModel)).toBe("-Z");
  });

  test("returns saved load markers without adding draft markers", () => {
    const savedLoad: Load = {
      id: "load-1",
      type: "force",
      selectionRef: "selection-side",
      parameters: { value: 500, units: "N", direction: [0, 0, -1] },
      status: "complete"
    };
    const markers = createViewerLoadMarkers({
      study: { ...study, loads: [savedLoad] } as unknown as Study,
      displayModel: legacySampleDisplayModel
    });

    expect(markers).toHaveLength(1);
    expect(markers[0]?.id).toBe("load-1");
  });

  test("uses edited load previews for viewer markers before the edit is saved", () => {
    const savedLoad: Load = {
      id: "load-1",
      type: "force",
      selectionRef: "selection-side",
      parameters: { value: 500, units: "N", direction: [0, 0, -1] },
      status: "complete"
    };
    const previewLoad: Load = {
      ...savedLoad,
      parameters: { ...savedLoad.parameters, direction: [0, 1, 0] }
    };

    const markers = createViewerLoadMarkers({
      study: { ...study, loads: [savedLoad] } as unknown as Study,
      loadPreviews: [previewLoad]
    });

    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({
      id: "load-1",
      direction: [0, 1, 0],
      directionLabel: "+Y",
      labelIndex: 0,
      stackIndex: 0,
      edited: true
    });
    expect(createViewerLoadMarkers({ study: { ...study, loads: [savedLoad] } as unknown as Study, loadPreviews: [] })[0]).not.toHaveProperty("edited");
  });

  test("draws no arrow while a typed direction cannot be read or has no length, and points an older load without one down", () => {
    const down: Load = { id: "load-1", type: "force", selectionRef: "selection-side", parameters: { value: 500, units: "N" }, status: "complete" };
    const markersFor = (parameters: Load["parameters"]) => createViewerLoadMarkers({ study: { ...study, loads: [down] } as unknown as Study, loadPreviews: [{ ...down, parameters: { ...down.parameters, ...parameters } }] });
    for (const x of [Number.NaN, 0]) expect(markersFor({ direction: [x, 0, 0], directionMode: "XYZ" })).toEqual([]);
    expect(markersFor({})).toMatchObject([{ direction: [0, 0, -1], directionLabel: "-Z" }]);
  });

  test("formats the viewport load label for reuse in the sidebar", () => {
    const marker = loadMarkerFromLoad({
      id: "load-1",
      type: "force",
      selectionRef: "selection-side",
      parameters: { value: 500, units: "N", direction: [0, 0, -1] },
      status: "complete"
    }, study, 0);

    expect(marker && labelOf(marker)).toBe("L1 F 500 N -Z");
  });

  test("numbers load labels globally across different faces", () => {
    const markers = createViewerLoadMarkers({
      study: {
        ...study,
        loads: [
          {
            id: "load-1",
            type: "force",
            selectionRef: "selection-side",
            parameters: { value: 500, units: "N", direction: [0, 0, -1] },
            status: "complete"
          },
          {
            id: "load-2",
            type: "force",
            selectionRef: "selection-back",
            parameters: { value: 500, units: "N", direction: [0, 0, -1] },
            status: "complete"
          }
        ]
      } as unknown as Study
    });

    expect(markers.map(labelOf)).toEqual(["L1 F 500 N -Z", "L2 F 500 N -Z"]);
    expect(markers.map((marker) => marker.stackIndex)).toEqual([0, 0]);
  });
  test("mirrors the domain validator's load-magnitude rule at the point of entry", () => {
    // Structural magnitudes are positive; direction is chosen separately, so a
    // negative number is a mistake rather than a reversed load.
    expect(loadMagnitudeError(500, "force")).toBeNull();
    expect(loadMagnitudeError(-1, "force")).toContain("greater than zero");
    expect(loadMagnitudeError(0, "force")).toContain("cannot be zero");
    expect(loadMagnitudeError(Number.NaN, "force")).toBe("Enter a number.");
    expect(loadMagnitudeError(-1, "pressure")).toContain("greater than zero");

    // Inward surface heat flux is signed: negative is cooling.
    expect(loadMagnitudeError(-500, "heat_flux")).toBeNull();
    expect(loadMagnitudeError(0, "heat_flux")).toContain("cannot be zero");
  });
});
