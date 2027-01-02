// The plate with a hole of the validation page, 120 x 60 x 6 mm with a hole of
// 15 mm in the middle, which our mesher meshes like a STEP upload.
// runValidationBenchmark.test.ts checks its sizes and the names of its faces.
import step from "./plateWithHole.step?raw";

export const PLATE_STEP: string = step;

/** The names of its faces, in the order of the file. */
export const PLATE_FACE_IDS: readonly string[] = ["face-fixed", "face-side-1", "face-top", "face-side-2", "face-bottom", "face-load", "face-hole"];
