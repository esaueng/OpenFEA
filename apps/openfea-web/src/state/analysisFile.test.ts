import type { Study } from "@openfea/schema";
import { expect, test } from "vitest";
import { openLocalProjectPayload } from "../localProjectFactory";
import { buildLocalProjectFile } from "../projectFile";
import { sampleProject } from "./testSupport";

const written = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;

test.each(["static_stress", "linear_buckling", "modal_analysis", "harmonic_response", "dynamic_structural", "steady_state_thermal"] as const)("a file of today with a %s study opens and saves unchanged", async (type) => {
  const { project, displayModel } = await sampleProject(type);
  const { studies } = openLocalProjectPayload(written(buildLocalProjectFile(project, displayModel)) as never).project;
  expect(written(studies)).toEqual(written(project.studies));
});

test("a goal and measured damping go through a file", async () => {
  const { project, displayModel, study } = await sampleProject("harmonic_response");
  const asked = { ...study, goal: { maxDisplacementMm: 1 }, solverSettings: { ...study.solverSettings, dampingMeasured: true } } as Study;
  const opened = openLocalProjectPayload(written(buildLocalProjectFile({ ...project, studies: [asked] }, displayModel)) as never).project;
  expect(written(opened.studies)).toEqual(written([asked]));
});
