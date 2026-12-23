// @vitest-environment happy-dom
import { bracketDisplayModel } from "@openfea/samples";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { CadViewer } from "../CadViewer";

vi.mock("@react-three/fiber", async (original) => ({
  ...(await original<typeof import("@react-three/fiber")>()),
  // The element around the canvas takes the keyboard.
  Canvas: ({ className, tabIndex, role, "aria-label": label, onKeyDown, onBlur }: ComponentProps<"div"> & { children: ReactNode }) => (
    <div className={className} tabIndex={tabIndex} role={role} aria-label={label} onKeyDown={onKeyDown} onBlur={onBlur} />
  )
}));

afterEach(cleanup);

type Props = ComponentProps<typeof CadViewer>;
const noop = () => {};
const base: Props = {
  displayModel: bracketDisplayModel, activeStep: "supports", selectedFaceId: null, payloadObjectSelectionMode: false, selectedPayloadObject: null,
  onViewerMiss: noop, onSelectFace: noop, onOpenEntry: noop, viewMode: "model", resultMode: "stress", showDeformed: false, resultPlaybackPlaying: false, showDimensions: false,
  sectionPlane: { enabled: false, axis: "x", offset: 0.5, flipped: false }, stressExaggeration: 1, resultFields: [], unitSystem: "SI", themeMode: "dark",
  fitSignal: 0, viewAxis: null, viewAxisSignal: 0, loadMarkers: [], supportMarkers: [], printLayerOrientation: null
};
const { faces } = bracketDisplayModel;

function show(overrides: Partial<Props> = {}) {
  const onSelectFace = vi.fn<Props["onSelectFace"]>();
  render(<CadViewer {...base} onSelectFace={onSelectFace} {...overrides} />);
  const view = screen.getByRole("application");
  view.focus();
  return { onSelectFace, view, press: (key: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(view, { key, ...init }), told: () => screen.getAllByRole("status").map(({ textContent }) => textContent).find((text) => text?.startsWith("Face ")) };
}

test("the arrow keys read out the faces one by one, and Enter picks one and opens its card", () => {
  const { onSelectFace, press, told } = show();
  expect(told()).toBeUndefined();
  press("ArrowRight");
  expect(told()).toMatch(new RegExp(`^Face 1 of ${faces.length}: ${faces[0]!.label}, .+ mm$`));
  press("ArrowDown");
  press("ArrowDown");
  press("ArrowLeft");
  expect(told()).toMatch(/^Face 2 of/);
  expect(onSelectFace).not.toHaveBeenCalled();
  press("Enter");
  expect(onSelectFace).toHaveBeenCalledExactlyOnceWith(faces[1], faces[1]!.center, undefined, { intent: "replace", card: { at: faces[1]!.center, behind: [] } });
  expect(told()).toBeUndefined();
});

test("Space adds and removes the face, and the walk goes on", () => {
  const { onSelectFace, press, told } = show();
  press("ArrowRight");
  press(" ");
  expect(onSelectFace).toHaveBeenLastCalledWith(faces[0], faces[0]!.center, undefined, { intent: "toggle" });
  expect(told()).toMatch(/^Face 1 of/);
});

test("Enter on one of the picked faces opens the card for all of them, and on another picks that one alone", () => {
  const { onSelectFace, press } = show({ selectedFaceId: faces[0]!.id, additionalSelectedFaceIds: [faces[1]!.id] });
  press("ArrowRight");
  press("Enter");
  expect(onSelectFace.mock.lastCall![3]).toMatchObject({ intent: "keep" });
  press("ArrowLeft");
  press("Enter");
  expect(onSelectFace.mock.lastCall![0]).toBe(faces.at(-1));
  expect(onSelectFace.mock.lastCall![3]).toMatchObject({ intent: "replace" });
});

test("the walk starts at the picked face, and ends with Escape or when the keyboard leaves", () => {
  const { press, told, view } = show({ selectedFaceId: faces[0]!.id });
  press("ArrowRight");
  expect(told()).toMatch(/^Face 2 of/);
  press("Escape");
  expect(told()).toBeUndefined();
  press("ArrowRight");
  fireEvent.blur(view);
  expect(told()).toBeUndefined();
});

test("keys with a modifier are the browser's, and other keys go on to the shortcuts", () => {
  const { press, told } = show();
  press("ArrowRight", { altKey: true });
  expect(told()).toBeUndefined();
  expect(press("ArrowRight")).toBe(false);
  expect(press("h")).toBe(true);
  expect(press("Escape")).toBe(true);
});

test("a side of a connection is picked without a card", () => {
  const { onSelectFace, press } = show({ activeStep: "connections" });
  press("ArrowRight");
  press("Enter");
  expect(onSelectFace.mock.lastCall![3]).toEqual({ intent: "replace", card: null });
});

test("while faces are added the walk says whether its face is picked, beside the number and Done", () => {
  const { press, told } = show({ selectedFaceId: faces[0]!.id, additionalSelectedFaceIds: [faces[1]!.id], faceCard: { at: faces[0]!.center, behind: [], adding: true } });
  press("ArrowRight");
  expect(told()).toMatch(/^Face 2 of .+, picked$/);
  press("ArrowRight");
  expect(told()).toMatch(/^Face 3 of .+, not picked$/);
  expect(screen.getByText("2 faces")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
});
