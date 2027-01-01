// The solid of the bracket sample, which our mesher meshes like a STEP upload.
// Its shape is that of BRACKET_CORE_CLOUD_GEOMETRY; sampleFaceAreas.test.ts
// compares them. The base and the upright keep a seam where they meet, so each face the
// viewer shows is a face of the file.
import step from "./bracketSolid.step?raw";

export const BRACKET_STEP: string = step;

/** The names of its faces, in the order of the file. */
export const BRACKET_FACE_IDS: readonly string[] = [
  "face-base-heel",
  "face-base-front",
  "face-upright-left",
  "face-base-back",
  "face-base-left",
  "face-base-end",
  "face-upright-front",
  "face-base-bottom",
  "face-load-top",
  "face-upright-back",
  "face-base-hole-1",
  "face-base-hole-2",
  "face-upright-right",
  "face-upright-hole",
  "face-web-front",
  "face-rib-side",
  "face-web-back"
];
