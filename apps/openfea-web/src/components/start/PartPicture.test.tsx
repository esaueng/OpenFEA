// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { SampleAnalysisType } from "../../lib/api";
import { DEMOS } from "./demos";
import { PartPicture } from "./PartPicture";
import { COARSE } from "./partShapes";

afterEach(cleanup);

function pictureOf(type: SampleAnalysisType, onShare = vi.fn(), first = 0.2) {
  const { sample, arrow, pose, slider: { min, max } } = DEMOS[type];
  const poseAt = (share: number) => pose(min + share * (max - min), 0);
  function Picture() {
    const [share, setShare] = useState(first);
    return <PartPicture sample={sample} pose={poseAt(share)} detail={COARSE} width={760} height={470} arrow={arrow} pull={{ share, poseAt, onPull: (next) => { onShare(next); setShare(next); } }} />;
  }
  const { container } = render(<Picture />);
  const group = container.querySelector<SVGGElement>(".part-arrow")!;
  group.setPointerCapture = vi.fn();
  vi.spyOn(container.querySelector(".part-arrows")!, "getBoundingClientRect").mockReturnValue({ width: 380, height: 235 } as DOMRect);
  /** In pixels of the window, where the picture has half its size. */
  const handle = () => { const { cx, cy } = Object.fromEntries(["cx", "cy"].map((name) => [name, Number(container.querySelector("circle")!.getAttribute(name)) / 2])); return { x: cx!, y: cy! }; };
  const point = (type: "pointerDown" | "pointerMove" | "pointerUp", x: number, y: number) => fireEvent[type](group, { clientX: x, clientY: y, button: 0, pointerId: 1 });
  return { onShare, handle, point };
}

describe("the handle of the arrow", () => {
  test.each([["static_stress", 0, -20], ["linear_buckling", 0, -15], ["steady_state_thermal", -12, 7]] as const)("%s: stays under the hand that pulls it", (type, x, y) => {
    const { handle, point, onShare } = pictureOf(type);
    const from = handle();
    point("pointerDown", from.x, from.y);
    point("pointerMove", from.x + x, from.y + y);
    const to = handle();
    expect(Math.hypot(to.x - from.x - x, to.y - from.y - y)).toBeLessThan(4);
    expect(onShare.mock.lastCall![0]).toBeGreaterThan(0.2);
  });

  test("goes no farther than its slider, and is let go", () => {
    const { handle, point, onShare } = pictureOf("static_stress");
    const { x, y } = handle();
    point("pointerMove", x, y - 50);
    expect(onShare).not.toHaveBeenCalled();
    point("pointerDown", x, y);
    point("pointerMove", x, y - 900);
    expect(onShare).toHaveBeenLastCalledWith(1);
    point("pointerMove", x, y + 900);
    expect(onShare).toHaveBeenLastCalledWith(0);
    point("pointerUp", x, y);
    point("pointerMove", x, y - 10);
    expect(onShare).toHaveBeenCalledTimes(2);
  });
});
