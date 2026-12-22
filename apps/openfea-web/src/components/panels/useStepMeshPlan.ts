import { useEffect, useMemo, useState } from "react";

import type { DisplayModel, MeshQuality, Study } from "@openfea/schema";

import type { StepFaceRegistry } from "../../stepFaces";
import type { StepMeshPlan, planStepMesh } from "../../stepMeshPlan";

type Loaded = { contentBase64: string; registry: StepFaceRegistry; planStepMesh: typeof planStepMesh };

export type StepMeshPlanState = { registry: StepFaceRegistry; plan: StepMeshPlan };

/** What the mesher would be asked for on this STEP part at `preset`. Null for other geometry and until the part's faces are read. */
export function useStepMeshPlan(study: Study, displayModel: DisplayModel, preset: MeshQuality): StepMeshPlanState | null {
  const contentBase64 = displayModel.nativeCad?.format === "step" ? displayModel.nativeCad.contentBase64 : undefined;
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  useEffect(() => {
    setLoaded(null);
    if (!contentBase64) return;
    let cancelled = false;
    // The registry module (occt-import-js) stays out of the main bundle.
    void Promise.all([import("../../stepFaces"), import("../../stepMeshPlan")])
      .then(async ([faces, planner]) => {
        const registry = faces.peekStepFaceRegistryForBase64(contentBase64) ?? await faces.stepFaceRegistryFromBase64(contentBase64);
        if (!cancelled) setLoaded({ contentBase64, registry, planStepMesh: planner.planStepMesh });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [contentBase64]);

  return useMemo(() => {
    if (!loaded || loaded.contentBase64 !== contentBase64) return null;
    const { registry, planStepMesh } = loaded;
    return { registry, plan: planStepMesh({ ...study, meshSettings: { ...study.meshSettings, preset } }, registry) };
  }, [loaded, contentBase64, study, preset]);
}
