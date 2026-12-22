import type { DisplayFace, Study } from "@openfea/schema";
import { expect, test } from "vitest";
import { generateSeriesBarsStep } from "../../../../libs/openfea-mesh-intake/src/stepFixtures";
import { buildStepFaceRegistry } from "../stepFaces";
import { connectTouchingFacesInStudy } from "./connectionCommands";
import { sampleProject } from "./testSupport";

test("ties bodies where they touch, once", async () => {
  const { default: occtimportjs } = await import("occt-import-js");
  const imported = (await occtimportjs()).ReadStepFile(new TextEncoder().encode(await generateSeriesBarsStep()), null);
  const registry = buildStepFaceRegistry(imported.meshes ?? []);
  const { study } = await sampleProject();
  const connect = (from: Study, faces: DisplayFace[] = registry.displayFaces) => connectTouchingFacesInStudy(from, registry, faces, "tie");

  const edit = connect(study);
  if ("rejected" in edit) throw new Error(edit.rejected);
  expect(edit.message).toBe("1 tie added where bodies touch. The next run builds a new mesh.");
  const [tie] = edit.study.contacts;
  const faceOf = (ref: string) => edit.study.namedSelections.find(({ id }) => id === ref)?.geometryRefs[0]?.entityId;
  const centers = [tie!.source, tie!.target].map((ref) => registry.faces.find(({ faceId }) => faceId === faceOf(ref))!.centroid[0]);
  for (const x of centers) expect(x).toBeCloseTo(60, 6);
  expect(edit.study.meshSettings.status).toBe("not_started");

  expect(connect(edit.study)).toEqual({ rejected: "All touching faces are already connected." });
});
