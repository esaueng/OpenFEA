// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { AskSlider, askEnd } from "./AskSlider";

afterEach(cleanup);

const slider = () => screen.getByRole<HTMLInputElement>("slider", { name: "Safety factor, slider" });
const slideTo = (value: string) => fireEvent.change(slider(), { target: { value } });

function show(asked: number, found?: number) {
  const [onTry, onStore] = [vi.fn(), vi.fn()];
  const view = render(<AskSlider name="Safety factor" asked={asked} found={found} onTry={onTry} onStore={onStore} />);
  return { onTry, onStore, track: view.container.firstElementChild as HTMLElement };
}

describe("where the scale ends", () => {
  test("leaves room above what is asked, on a round number", () => {
    expect([askEnd(1, undefined), askEnd(2, undefined), askEnd(3, undefined)]).toEqual([2, 5, 10]);
    // Steps of 0.1 need some length to be steps at all.
    expect(askEnd(0.02, undefined)).toBe(1);
  });

  test("has what the part has on it, unless that is far off", () => {
    expect(askEnd(2, 8)).toBe(10);
    expect(askEnd(2, 400)).toBe(5);
  });
});

describe("the slider of a factor", () => {
  test("shows the number while it moves and stores it once, on release", () => {
    const { onTry, onStore } = show(2, 4);
    slideTo("2.4");
    slideTo("2.7");
    expect(onTry.mock.calls).toEqual([[2.4], [2.7]]);
    expect(onStore).not.toHaveBeenCalled();
    fireEvent.pointerUp(slider());
    expect(onTry).toHaveBeenLastCalledWith(null);
    fireEvent.blur(slider());
    expect(onStore.mock.calls).toEqual([[2.7]]);
  });

  test("a key stores when it comes up", () => {
    const { onStore } = show(2, 4);
    slideTo("2.1");
    slideTo("2.2");
    expect(onStore).not.toHaveBeenCalled();
    fireEvent.keyUp(slider(), { key: "ArrowRight" });
    expect(onStore.mock.calls).toEqual([[2.2]]);
  });

  test("stores nothing where it ends up at the number it had", () => {
    const { onStore } = show(2, 4);
    slideTo("2.4");
    slideTo("2");
    fireEvent.pointerUp(slider());
    expect(onStore).not.toHaveBeenCalled();
  });

  test("never asks for nothing", () => {
    const { onStore } = show(2);
    slideTo("0");
    fireEvent.pointerUp(slider());
    expect(onStore).toHaveBeenCalledWith(0.1);
  });

  test("a number that was typed finer than a step is read out as it is", () => {
    show(0.02);
    expect(slider().getAttribute("aria-valuetext")).toBe("0.02");
    slideTo("0.3");
    expect(slider().getAttribute("aria-valuetext")).toBe("0.3");
  });

  test("Escape takes the move back, and the rest of the same press moves nothing", () => {
    const onKeyDown = vi.fn();
    const [onTry, onStore] = [vi.fn(), vi.fn()];
    render(<div onKeyDown={onKeyDown}><AskSlider name="Safety factor" asked={2} found={4} onTry={onTry} onStore={onStore} /></div>);
    slideTo("3");
    fireEvent.keyDown(slider(), { key: "Escape" });
    // It ends the move and not the form around it.
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(slider().value).toBe("2");
    // The key comes up while the slider is still held.
    fireEvent.keyUp(slider(), { key: "Escape" });
    slideTo("3.5");
    fireEvent.pointerUp(slider());
    expect(onStore).not.toHaveBeenCalled();
    fireEvent.keyDown(slider(), { key: "Escape" });
    expect(onKeyDown).toHaveBeenCalledOnce();
    slideTo("3.5");
    fireEvent.pointerUp(slider());
    expect(onStore).toHaveBeenCalledWith(3.5);
  });

  test("a press after one that was broken off moves it again", () => {
    const { onStore } = show(2, 4);
    slideTo("3");
    fireEvent.keyDown(slider(), { key: "Escape" });
    fireEvent.pointerCancel(slider());
    fireEvent.pointerDown(slider());
    slideTo("3.5");
    fireEvent.pointerUp(slider());
    expect(onStore).toHaveBeenCalledWith(3.5);
  });

  test("so does a key, with no press before it", () => {
    const { onStore } = show(2, 4);
    slideTo("3");
    fireEvent.keyDown(slider(), { key: "Escape" });
    fireEvent.keyUp(slider(), { key: "Escape" });
    fireEvent.pointerCancel(slider());
    slideTo("2.1");
    fireEvent.keyUp(slider(), { key: "ArrowRight" });
    expect(onStore.mock.calls).toEqual([[2.1]]);
  });

  test("marks what the run found, where that is on the scale", () => {
    expect(show(2, 4).track.querySelector("i")).toBeTruthy();
    cleanup();
    expect(show(2, 400).track.querySelector("i")).toBeNull();
    cleanup();
    expect(show(2).track.querySelector("i")).toBeNull();
  });
});
