import { useEffect, useState } from "react";
import type { DisplayModel } from "@openfea/schema";
import type { StepFaceRegistry } from "../../stepFaces";
import { loadModule } from "../../lib/loadModule";

/** The faces of a STEP part, read from its file. Null for other geometry, without a model, and until they are read. */
export function useStepFaceRegistry(displayModel: DisplayModel | null): StepFaceRegistry | null {
  const contentBase64 = displayModel?.nativeCad?.format === "step" ? displayModel.nativeCad.contentBase64 : undefined;
  const [loaded, setLoaded] = useState<{ contentBase64: string; registry: StepFaceRegistry } | null>(null);

  useEffect(() => {
    if (!contentBase64) return;
    let cancelled = false;
    // The registry module (occt-import-js) stays out of the main bundle.
    void loadModule(() => import("../../stepFaces"))
      .then(async (faces) => {
        const registry = faces.peekStepFaceRegistryForBase64(contentBase64) ?? await faces.stepFaceRegistryFromBase64(contentBase64);
        if (!cancelled) setLoaded({ contentBase64, registry });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [contentBase64]);

  return loaded && loaded.contentBase64 === contentBase64 ? loaded.registry : null;
}
