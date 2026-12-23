import type { SetupFindings, setupFindings } from "../setupFindings";
import type { StepFaceRegistry } from "../stepFaces";
import type { WorkspaceRuntime } from "./runtime";
import { readStepRegistry, stepContent } from "./stepModel";
import { stepRegistryOf } from "./stepRegistry";
import { shallowEqual, watch } from "./store";
import { patchSlice, studyOf, type WorkspaceState } from "./workspaceState";

type Rule = typeof setupFindings;

const loadRule = async (): Promise<Rule> => (await import("../setupFindings")).setupFindings;

/** Keeps what the faces of the part say about the open study up to date. The first look at a part takes a moment, the next ones do not. */
export function watchSetup({ store }: WorkspaceRuntime, load = loadRule, readRegistry = readStepRegistry): () => void {
  let rule: Rule | null = null;
  const inputs = (state: WorkspaceState) => {
    const study = studyOf(state);
    const { failure } = state.run;
    return { study, displayModel: state.document.displayModel, wasRefused: failure !== null && failure.studyId === study?.id && failure.isFreeToMove === true };
  };
  const keep = (isChecking: boolean, findings: SetupFindings | null = null) => store.update((state) => patchSlice(state, "setup", { isChecking, findings }));

  return watch(store, inputs, ({ study, displayModel, wasRefused }) => {
    if (!study || !displayModel || !(study.constraints.length || study.loads.length)) return keep(false);
    const look = (registry: StepFaceRegistry | null) => {
      try {
        keep(false, rule!({ study, displayModel, registry, wasRefused }));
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
