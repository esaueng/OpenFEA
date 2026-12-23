import { addAfterEffect, useThree } from "@react-three/fiber";
import { type MouseEvent, useEffect } from "react";
import type { DisplayFace, DisplayModel } from "@openfea/schema";
import * as THREE from "three";
import { modelToViewerMatrix } from "../../modelOrientation";
import { FaceButton } from "./FaceCard";
import type { FaceName } from "./faceNames";
import { facesTurnedAway } from "./picking/partSight";
import type { PartFaces } from "./results/solvedFaces";

const MAX_HIDDEN = 4;
/** After this long without a frame the camera rests. */
const REST_MS = 150;

/** Finds the largest faces that cannot be clicked from where the camera rests. */
export function HiddenFacesTracker({ part, displayModel, onFound }: { part: PartFaces; displayModel: DisplayModel; onFound: (faceIds: readonly string[]) => void }) {
  const { camera, invalidate } = useThree();
  useEffect(() => {
    const toPart = modelToViewerMatrix(displayModel).invert();
    let from = "";
    let timer: number | undefined;
    const look = () => {
      const parallel = camera instanceof THREE.OrthographicCamera;
      const eye = parallel ? new THREE.Vector4(...camera.getWorldDirection(new THREE.Vector3()).negate(), 0) : new THREE.Vector4(...camera.position, 1);
      const seenFrom = eye.toArray().map((value) => value.toFixed(4)).join();
      if (seenFrom === from) return;
      from = seenFrom;
      const known = new Set(displayModel.faces.map(({ id }) => id));
      onFound(facesTurnedAway(part, eye.applyMatrix4(toPart)).filter((faceId) => known.has(faceId)).slice(0, MAX_HIDDEN));
    };
    const unsubscribe = addAfterEffect(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(look, REST_MS);
    });
    invalidate();
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [camera, displayModel, invalidate, onFound, part]);
  return null;
}

/** The faces that cannot be clicked from here, and while faces are added to the picked ones, how many there are. */
export function HiddenFaces({ faces, walkedText, pickedFaceIds, nameOf, onPoint, onPick, onDone }: {
  faces: readonly DisplayFace[];
  /** The face that the arrow keys have reached. */
  walkedText: string | null;
  pickedFaceIds: readonly string[];
  nameOf: (face: DisplayFace) => FaceName;
  onPoint: (faceId: string | null) => void;
  onPick: (face: DisplayFace, event: MouseEvent) => void;
  /** Ends the adding of faces. */
  onDone?: (event: MouseEvent) => void;
}) {
  useEffect(() => () => onPoint(null), [onPoint]);
  const names = faces.map((face) => nameOf(face).name);
  return (
    <div className="face-strip">
      {onDone ? (
        <>
          {walkedText ? <span aria-hidden="true">{walkedText}.</span> : null}
          <strong>{pickedFaceIds.length === 1 ? `1 face${walkedText ? "" : ". Pick the others."}` : `${pickedFaceIds.length} faces`}</strong>
          <button type="button" onClick={onDone}>Done</button>
        </>
      ) : null}
      {faces.length ? (
        <div role="group" aria-label="Faces that are not in sight">
          <span aria-hidden="true">Not in sight:</span>
          {faces.map((face, index) => (
            <FaceButton key={face.id} face={face} picked={pickedFaceIds.includes(face.id)} sized={names.indexOf(names[index]!) !== names.lastIndexOf(names[index]!)} nameOf={nameOf} onPoint={onPoint} onPick={(event) => onPick(face, event)} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
