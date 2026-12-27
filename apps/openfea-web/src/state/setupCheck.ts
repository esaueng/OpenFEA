import type { DisplayModel, Study } from "@openfea/schema";
import type { SetupFindings, setupFindings } from "../setupFindings";
import type { StepFaceRegistry } from "../stepFaces";
import type { WorkspaceRuntime } from "./runtime";
import { readStepRegistry, stepContent } from "./stepModel";
import { stepRegistryOf } from "./stepRegistry";
import { shallowEqual, watch } from "./store";
import { patchSlice, studyOf, type WorkspaceState } from "./workspaceState";
import { loadModule } from "../lib/loadModule";

type Rule = typeof setupFindings;

const loadRule = async (): Promise<Rule> => (await loadModule(() => import("../setupFindings"))).setupFindings;

/** Keeps what the faces of the part say about the open study up to date. The first look at a part takes a moment, the next ones do not. */
export function watchSetup({ store }: WorkspaceRuntime, load = loadRule, readRegistry = readStepRegistry): () => void {
  let rule: Rule | null = null;
  const inputs = (state: WorkspaceState) => {
    const study = studyOf(state);
    const { failure } = state.run;
    return { study, displayModel: state.document.displayModel, wasRefused: failure !== null && failure.studyId === study?.id && failure.isFreeToMove === true };
  };
  const keep = (isChecking: boolean, findings: SetupFindings | null = null) => store.update((state) => patchSlice(state, "setup", { isChecking, findings }));
  const remember = (study: Study, displayModel: DisplayModel, { movement, conflict }: SetupFindings) => store.update((state) => patchSlice(state, "setup", {
    known: [...state.setup.known.filter((other) => other.study.id !== study.id && state.document.project?.studies.includes(other.study)), { study, displayModel, movement, conflict }]
  }));

  return watch(store, inputs, ({ study, displayModel, wasRefused }) => {
    if (!study || !displayModel || !(study.constraints.length || study.loads.length)) return keep(false);
    const look = (registry: StepFaceRegistry | null) => {
      try {
        const findings = rule!({ study, displayModel, registry, wasRefused });
        keep(false, findings);
        remember(study, displayModel, findings);
      } catch {
        // The solver says itself what is wrong.
        keep(false);
      }
    };
    const content = stepContent(displayModel);
    const known = stepRegistryOf(store.getState());
    if (rule && (known || !content)) return look(known);
    let isCancelled = false;
    keep(true);
    Promise.all([rule ?? load(), content ? readRegistry(content) : null]).then(([loaded, registry]) => {
      rule = loaded;
      if (!isCancelled) look(registry);
    }, () => {
      if (!isCancelled) keep(false);
    });
    return () => {
      isCancelled = true;
    };
  }, shallowEqual);
}
