import { describe, expect, test } from "vitest";
import {
  isEditableShortcutTarget,
  printLayerOrientationForViewer,
  shouldShowStartScreen
} from "./appShellState";

describe("app shell state", () => {
  test("shows the start screen when home is requested from an open project", () => {
    expect(shouldShowStartScreen({ homeRequested: true, hasProject: true, hasDisplayModel: true })).toBe(true);
  });

  test("keeps the workspace open when a project exists before simulation creation", () => {
    expect(shouldShowStartScreen({ homeRequested: false, hasProject: true, hasDisplayModel: true })).toBe(false);
  });

  test("ignores single-key shortcuts while editing form fields", () => {
    expect(isEditableShortcutTarget({ tagName: "INPUT", isContentEditable: false })).toBe(true);
    expect(isEditableShortcutTarget({ tagName: "TEXTAREA", isContentEditable: false })).toBe(true);
    expect(isEditableShortcutTarget({ tagName: "SELECT", isContentEditable: false })).toBe(true);
    expect(isEditableShortcutTarget({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(isEditableShortcutTarget({ tagName: "BUTTON", isContentEditable: false })).toBe(false);
    expect(isEditableShortcutTarget(null)).toBe(false);
  });

  test("uses draft print direction for viewer preview before material is applied", () => {
    expect(printLayerOrientationForViewer("z", "x")).toBe("x");
    expect(printLayerOrientationForViewer("z", null)).toBeNull();
    expect(printLayerOrientationForViewer("z", undefined)).toBe("z");
  });
});
