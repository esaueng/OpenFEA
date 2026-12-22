// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { StartScreen } from "./StartScreen";

afterEach(cleanup);

function start(patch: Partial<Parameters<typeof StartScreen>[0]> = {}) {
  const actions = { onLoadSample: vi.fn(), onCreateProject: vi.fn(), onOpenProject: vi.fn(), onOpenStored: vi.fn() };
  render(
    <StartScreen
      {...actions}
      library={{ list: () => Promise.resolve([]), rename: () => Promise.resolve(), remove: () => Promise.resolve() }}
      files={{ list: () => Promise.resolve([]), remove: () => Promise.resolve() }}
      {...patch}
    />
  );
  return actions;
}

const press = (key: string, options: object = {}) => fireEvent.keyDown(document.activeElement!, { key, ...options });

test("the keys on the start page work before anything is clicked", () => {
  const { onCreateProject, onLoadSample } = start();
  press("n");
  expect(onCreateProject).toHaveBeenCalledOnce();
  press("Enter");
  expect(onLoadSample).toHaveBeenCalledWith("bracket", "static_stress");
});

test("Enter goes on with a project that is still open, and a key held down from the page before does nothing", () => {
  const onContinue = vi.fn();
  const { onLoadSample } = start({ continueProject: { name: "Bracket", onContinue } });
  press("Enter", { repeat: true });
  expect(onContinue).not.toHaveBeenCalled();
  press("Enter");
  expect(onContinue).toHaveBeenCalledOnce();
  expect(onLoadSample).not.toHaveBeenCalled();
});

// WCAG 2.1.4: a single key must not act on someone who is using a control.
test("the keys do nothing while a control has the focus", () => {
  const { onCreateProject, onLoadSample } = start();
  const chooseFile = vi.spyOn(HTMLInputElement.prototype, "click");
  screen.getByRole("button", { name: /New study/ }).focus();
  for (const key of ["n", "o", "Enter"]) press(key);
  expect(onCreateProject).not.toHaveBeenCalled();
  expect(onLoadSample).not.toHaveBeenCalled();
  expect(chooseFile).not.toHaveBeenCalled();
  chooseFile.mockRestore();
});
