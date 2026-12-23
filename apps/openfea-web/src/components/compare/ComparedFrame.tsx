import type { Ref } from "react";
import type { ComparedSideId } from "../../state/comparison";
import type { Store } from "../../state/store";
import { useWorkspace } from "../../state/workspace";
import type { ThemeMode } from "../../workspaceViewTypes";
import { type LabelView, ViewLabels } from "../viewer/annotations/ViewLabels";
import { displayUnitText } from "../../unitDisplay";
import { placesOf, type ComparedView } from "./comparedView";

export const pictureTextId = (side: ComparedSideId) => `compared-${side}`;

const ignore = () => undefined;

/** The names over the pictures, the right picture, and a word where one is missing. */
export function ComparedFrame({ compared, isNarrow, copy, labels, themeMode }: { compared: ComparedView; isNarrow: boolean; copy: Ref<HTMLCanvasElement>; labels: Store<LabelView>; themeMode: ThemeMode }) {
  const { shown } = compared;
  const { inScene, isSplit } = placesOf(compared, isNarrow);
  const sides = isSplit ? (["left", "right"] as const) : [inScene];
  const isCopied = isSplit && inScene === "left" && shown.right.picture !== null;
  return (
    <>
      <div className="compared-heads" role={isSplit ? undefined : "status"}>
        {sides.map((side) => <PictureHead key={isSplit ? side : "alone"} compared={compared} side={side} />)}
      </div>
      {isCopied ? (
        <div className="compared-copy">
          <canvas ref={copy} role="img" aria-labelledby={pictureTextId("right")} />
        </div>
      ) : null}
      {isCopied ? <ViewLabels store={labels} themeMode={themeMode} onOpenEntry={ignore} /> : null}
      {sides.map((side) => (shown[side].picture ? null : <NoPicture key={side} compared={compared} side={side} half={isSplit ? side : undefined} />))}
    </>
  );
}

function PictureHead({ compared: { shown }, side }: { compared: ComparedView; side: ComparedSideId }) {
  const { name, caseName, own, figures, under, picture } = shown[side];
  const { timeSeconds } = picture ?? {};
  return (
    <p id={pictureTextId(side)} className="compared-head">
      <strong>{name}</strong>{" "}
      {[caseName, own].map((text, index) => (text ? <span key={index} className="compared-own">{displayUnitText(text)}{" "}</span> : null))}
      <span>
        {figures.map(({ id, text }, index) => (
          <span key={id}>{index ? ", " : ""}{displayUnitText(text)}{id === "safety_factor" && under ? <em> {under}</em> : null}</span>
        ))}
        {timeSeconds === undefined ? null : `, drawn at ${Number(timeSeconds.toPrecision(3))} s`}
      </span>
    </p>
  );
}

function NoPicture({ compared: { shown }, side, half }: { compared: ComparedView; side: ComparedSideId; half?: ComparedSideId }) {
  const { runs } = useWorkspace();
  const { noPicture, canRunAgain } = shown[side];
  return (
    <div className="compared-empty" data-half={half}>
      <p>{noPicture}</p>
      {canRunAgain ? <button type="button" className="secondary" onClick={() => void runs.start()}>Run it again</button> : null}
    </div>
  );
}
