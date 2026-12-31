import { useEffect, useMemo, useState } from "react";

import { geometrySourceForStudy } from "@openfea/core-adapter";
import type { DisplayModel, Study } from "@openfea/schema";

import { mesherOf } from "../../meshMaker";
import type { StepFaceRegistry } from "../../stepFaces";
import type { StepMeshPlan } from "../../stepMeshPlan";
import { useStepFaceRegistry } from "./useStepFaceRegistry";
import { loadModule } from "../../lib/loadModule";

export type StepMeshPlanState = { registry: StepFaceRegistry; plan: StepMeshPlan };

/** What the mesher was asked for on this STEP part, or would be where it has no mesh. Null for other geometry and until the part's faces are read. */
export function useStepMeshPlan(study: Study, displayModel: DisplayModel): StepMeshPlanState | null {
  const registry = useStepFaceRegistry(displayModel);
  const [planner, setPlanner] = useState<typeof import("../../stepMeshPlan") | null>(null);

  useEffect(() => {
    if (!registry) return;
    let cancelled = false;
    void loadModule(() => import("../../stepMeshPlan")).then((module) => { if (!cancelled) setPlanner(module); }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [registry]);

  return useMemo(() => registry && planner ? { registry, plan: planner.planStepMesh(study, registry, geometrySourceForStudy(study, displayModel)?.units ?? "mm", mesherOf(study.meshSettings.summary)) } : null, [registry, planner, study, displayModel]);
}
