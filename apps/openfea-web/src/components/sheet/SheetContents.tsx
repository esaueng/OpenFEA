import { memo, useEffect, useState } from "react";
import type { Study } from "@openfea/schema";
import type { JudgedFigures } from "../../runHistory";
import { judgedFiguresOf } from "../../state/comparedRuns";
import { compareParts } from "../../state/comparison";
import { sessionOf, type SheetTab } from "../../state/workspaceState";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { ElementShapesTab } from "./ElementShapesTab";
import { LogTab } from "./LogTab";
import { MeshCheckTab } from "./MeshCheckTab";
import { RunsTab } from "./RunsTab";
import "../../styles/sheet-tables.css";

/** What a tab of the sheet shows. Only the log is about no study. */
export const SheetContents = memo(function SheetContents({ tab, study }: { tab: SheetTab; study: Study | null }) {
  if (tab === "log" || !study) return <LogTab />;
  if (tab === "comparison") {
    const { CompareTable } = compareParts();
    return <CompareTable />;
  }
  if (tab === "runs") return <RunsOfStudy key={study.id} study={study} />;
  if (tab === "element_shapes") return <ElementShapesTab study={study} />;
  if (study.type === "static_stress") return <MeshCheckTab key={study.id} study={study} />;
  return <p className="sheet-empty">Finer meshes can be compared for static studies only. For this study, make the mesh finer and run again: the runs stand side by side under Runs.</p>;
});

function RunsOfStudy({ study }: { study: Study }) {
  const { store, comparison: { open, close } } = useWorkspace();
  const project = useWorkspaceState((state) => state.document.project)!;
  const results = useWorkspaceState((state) => state.results);
  const shownRunId = useWorkspaceState((state) => sessionOf(state)?.runId);
  const comparison = useWorkspaceState((state) => state.comparison);
  const [judged, setJudged] = useState<ReadonlyMap<string, JudgedFigures>>();
  useEffect(() => {
    let isLatest = true;
    // Without them the figures of the whole part stay, which every run keeps.
    void judgedFiguresOf(store.getState(), study.id).then((figures) => { if (isLatest) setJudged(figures); }, () => undefined);
    return () => { isLatest = false; };
  }, [project, results, store, study.id]);
  return (
    <RunsTab
      project={project}
      study={study}
      shownRunId={shownRunId}
      judged={judged}
      compared={comparison ? [comparison.left.runId, comparison.right.runId] : undefined}
      onCompare={(older, newer) => open({ left: { studyId: study.id, runId: older }, right: { studyId: study.id, runId: newer } })}
      onStopComparing={close}
    />
  );
}
