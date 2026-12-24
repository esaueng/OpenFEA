// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { MenuButton } from "./PopupMenu";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test("a menu stays at its button, and in the window, when a phone is turned", () => {
  let button = { left: 340, top: 200 };
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const { left, top } = this.matches("[role=menu]") ? { left: 0, top: 0 } : button;
    const [width, height] = this.matches("[role=menu]") ? [200, 180] : [40, 40];
    return new DOMRect(left, top, width, height);
  });
  const turnTo = (width: number, height: number) => {
    Object.assign(window, { innerWidth: width, innerHeight: height });
    fireEvent(window, new Event("resize"));
  };
  turnTo(390, 844);
  render(<MenuButton label="View" items={() => [{ id: "fit", label: "Fit", run: () => {} }]}>View</MenuButton>);
  fireEvent.click(screen.getByRole("button", { name: "View" }));
  const place = () => { const { left, top } = screen.getByRole("menu").style; return [left, top]; };
  expect(place()).toEqual(["182px", "240px"]);
  button = { left: 300, top: 160 };
  turnTo(844, 390);
  expect(place()).toEqual(["300px", "200px"]);
  button = { left: 300, top: 300 };
  turnTo(844, 390);
  // With no room below it opens above the button, and only without room there over it.
  expect(place()).toEqual(["300px", "120px"]);
  button = { left: 300, top: 100 };
  turnTo(844, 300);
  expect(place()).toEqual(["300px", "112px"]);
});
