import type { DisplayFace, Study } from "@openfea/schema";
import { CONNECTION_DEFINITIONS, type ConnectionType } from "@openfea/study-core";
import { isConnected, newConnection } from "../connections";
import { meshSettingsWithoutMesh } from "../meshLocalSizing";
import type { StepFaceRegistry } from "../stepFaces";
import { findTouchingFaces } from "../touchingFaces";
import { patchedStudy, selectionPatchForFace, type StudyEdit } from "./studyEdit";

/** Connects every pair of faces where two bodies touch, unless they already are. */
export function connectTouchingFacesInStudy(study: Study, registry: StepFaceRegistry, faces: readonly DisplayFace[], type: ConnectionType): StudyEdit | { rejected: string } {
  const touching = findTouchingFaces(registry);
  if (!touching.length) return { rejected: "No bodies touch each other. Choose the two faces to connect." };
  let next = study;
  for (const { first, second } of touching) {
    const [source, target] = [first, second].map((faceId) => {
      const face = faces.find(({ id }) => id === faceId);
      if (!face) return null;
      const { selection, namedSelections } = selectionPatchForFace(next, face);
      next = patchedStudy(next, { namedSelections });
      return selection.id;
    });
    if (!source || !target || isConnected(next, [source, target])) continue;
    next = patchedStudy(next, { contacts: [...next.contacts, newConnection(type, source, target)] });
  }
  const added = next.contacts.length - study.contacts.length;
  if (!added) return { rejected: "All touching faces are already connected." };
  return {
    study: patchedStudy(next, { meshSettings: meshSettingsWithoutMesh(study.meshSettings) }),
    message: `${added} ${CONNECTION_DEFINITIONS[type].noun}${added === 1 ? "" : "s"} added where bodies touch. The next run builds a new mesh.`
  };
}
