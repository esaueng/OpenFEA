import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import type { SampleModelId } from "../../lib/api";
import type { Arrow } from "./demos";
import { arrowTo, cornersOf, drawPart, floorOf, paint, partShape, viewOn, type Detail, type Pose, type ScreenPoint, type View } from "./partShapes";

/** An arrow with a handle, which a hand pulls out and pushes back. */
export interface Pull {
  /** From 0 to 1, how far it is pulled out. */
  share: number;
  /** How far it is drawn, while it still comes on. */
  drawn?: number;
  poseAt: (share: number) => Pose;
  onPull: (share: number) => void;
}

interface PartPictureProps {
  sample: SampleModelId;
  pose: Pose;
  detail: Detail;
  width: number;
  height: number;
  arrow?: Arrow;
  pull?: Pull;
}

/** Free of the edges of its picture. */
const MARGIN = 14;
/** How much farther than the picture the floor goes, of its size. Matches .part-floor. */
const FLOOR = { across: 0.35, down: 0.12 };

/** For one of the picture, which is shown a little larger than it is on a wide window. */
const pixels = () => Math.min(3, Math.max(2, Math.ceil(window.devicePixelRatio * 1.4)));

/** A sample part in its holder on a floor, with the colors of a result. It is only to be seen: what it shows is said beside it. */
export function PartPicture({ sample, pose, detail, width, height, arrow, pull }: PartPictureProps) {
  const shape = partShape(sample);
  const view = useMemo((): View => {
    const { project } = viewOn(cornersOf(partShape(sample)), width - 2 * MARGIN, height - 2 * MARGIN);
    return {
      box: { width, height },
      project: (point) => {
        const [x, y] = project(point);
        return [x + MARGIN, y + MARGIN];
      }
    };
  }, [height, sample, width]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [sharpness] = useState(pixels);
  // As elements of the page, this many faces would take a slow computer longer than a frame, and nothing else would get its turn.
  useLayoutEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (context) paint(context, drawPart(shape, view, pose, detail), view.box, sharpness);
  });
  const place = ({ from, length, longest = length }: Arrow, pose: Pose, share = 0) => arrowTo(shape, view, pose, { from, length: length + (longest - length) * share });
  // A free end that goes along the arrow takes the handle with it. One that goes aside would lead a hand astray.
  const goesAlong = arrow && shape.piece.bends.some((share, axis) => share * arrow.from[axis]! !== 0);
  return (
    <div className="part-picture" style={{ "--shape": `${width} / ${height}` } as CSSProperties} aria-hidden="true">
      <Floor sample={sample} view={view} />
      <canvas ref={canvas} width={width * sharpness} height={height * sharpness} />
      {arrow ? (
        <svg className="part-arrows" viewBox={`0 0 ${width} ${height}`}>
          <LoadArrow kind={arrow.kind} picture={view.box} size={Math.max(0.5, Math.min(1, width / 480))} {...place(arrow, pose, pull?.drawn ?? pull?.share)} pull={pull} tailAt={(share) => place(arrow, (goesAlong && pull?.poseAt(share)) || pose, share).tail} />
        </svg>
      ) : null}
    </div>
  );
}

const Floor = memo(function Floor({ sample, view }: { sample: SampleModelId; view: View }) {
  const { lines, shadow } = floorOf(partShape(sample), view);
  const { width, height } = view.box;
  return (
    <svg className="part-floor" viewBox={`${-FLOOR.across * width} ${-FLOOR.down * height} ${(1 + 2 * FLOOR.across) * width} ${(1 + 2 * FLOOR.down) * height}`}>
      <path d={lines} />
      <polygon points={shadow} />
    </svg>
  );
});

interface LoadArrowProps {
  kind: Arrow["kind"];
  picture: { width: number; height: number };
  /** Its head is smaller in a small picture. */
  size: number;
  head: ScreenPoint;
  tail: ScreenPoint;
  pull?: Pull;
  tailAt: (share: number) => ScreenPoint;
}

function LoadArrow({ kind, picture, size, head, tail, pull, tailAt }: LoadArrowProps) {
  const hold = useRef<{ x: number; y: number; share: number; perPixel: ScreenPoint } | null>(null);
  const tipSize = { length: 17 * size, half: 8 * size };
  const long = Math.hypot(tail[0] - head[0], tail[1] - head[1]) || 1;
  const [along, down] = [(tail[0] - head[0]) / long, (tail[1] - head[1]) / long];
  const tip = ([x, y]: ScreenPoint, way: 1 | -1) => {
    const [bx, by] = [x + way * along * tipSize.length, y + way * down * tipSize.length];
    return `${x.toFixed(1)},${y.toFixed(1)} ${(bx - down * tipSize.half).toFixed(1)},${(by + along * tipSize.half).toFixed(1)} ${(bx + down * tipSize.half).toFixed(1)},${(by - along * tipSize.half).toFixed(1)}`;
  };
  const [from, to] = [kind === "shake" ? 1 : 0, 1].map((ends) => ends * tipSize.length * 0.8);
  const shaft = { x1: tail[0] - along * from!, y1: tail[1] - down * from!, x2: head[0] + along * to!, y2: head[1] + down * to! };

  function take(event: PointerEvent<SVGGElement>): void {
    const drawing = event.currentTarget.ownerSVGElement;
    if (!pull || !drawing || event.button !== 0) return;
    const { width, height } = drawing.getBoundingClientRect();
    const scale = Math.min(width / picture.width, height / picture.height) || 1;
    // The free end moves as well, so the handle does not go as far as the arrow gets longer.
    const [none, all] = [tailAt(0), tailAt(1)];
    const [x, y] = [all[0] - none[0], all[1] - none[1]];
    const way = (x ** 2 + y ** 2) * scale || 1;
    event.currentTarget.setPointerCapture(event.pointerId);
    hold.current = { x: event.clientX, y: event.clientY, share: pull.share, perPixel: [x / way, y / way] };
  }

  function move({ clientX, clientY }: PointerEvent): void {
    const { current } = hold;
    if (!current) return;
    const further = (clientX - current.x) * current.perPixel[0] + (clientY - current.y) * current.perPixel[1];
    pull?.onPull(Math.min(1, Math.max(0, current.share + further)));
  }

  const letGo = () => { hold.current = null; };
  return (
    <g className="part-arrow" data-pulls={pull ? "" : undefined} onPointerDown={take} onPointerMove={move} onPointerUp={letGo} onPointerCancel={letGo}>
      {pull ? <line className="reach" x1={tail[0]} y1={tail[1]} x2={head[0]} y2={head[1]} /> : null}
      <line className="outline" {...shaft} strokeWidth={5 * size + 4} />
      <line {...shaft} strokeWidth={5 * size} />
      <polygon points={tip(head, 1)} />
      {kind === "shake" ? <polygon points={tip(tail, -1)} /> : null}
      {pull ? <circle cx={tail[0]} cy={tail[1]} r="9" /> : null}
    </g>
  );
}
