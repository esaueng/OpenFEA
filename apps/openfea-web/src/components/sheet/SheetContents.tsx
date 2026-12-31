import { memo, useEffect, useMemo, useState } from "react";
import type { Study } from "@openfea/schema";
import { strengthText } from "../../runHistory";
import { runsOnRecord, type RunsOnRecord } from "../../state/comparedRuns";
import { compareParts } from "../../state/comparison";
import { shallowEqual } from "../../state/store";
import { sessionOf, type SheetTab, type WorkspaceState } from "../../state/workspaceState";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { AnalysisTab } from "./AnalysisTab";
import { ElementShapesTab } from "./ElementShapesTab";
import { LoadCasesTab } from "./LoadCasesTab";
import { LogTab } from "./LogTab";
import { MeshCheckTab } from "./MeshCheckTab";
import { RunsTab } from "./RunsTab";
import { TwoMeshesTab } from "./TwoMeshesTab";
import "../../styles/sheet-tables.css";
import "../../styles/analysis-tabs.css";

/** What a tab of the sheet shows. Only the log is about no study. */
export const SheetContents = memo(function SheetContents({ tab, study }: { tab: SheetTab; study: Study | null }) {
  if (tab === "log" || !study) return <LogTab />;
  if (tab === "comparison") {
    const { CompareTable } = compareParts();
    return <CompareTable />;
  }
  if (tab === "loads_and_cases") return <LoadCasesTab key={study.id} study={study} />;
  if (tab === "runs") return <RunsOfStudy key={study.id} study={study} />;
  if (tab === "element_shapes") return <ElementShapesTab study={study} />;
  if (tab === "analysis" || tab === "load_steps") return <AnalysisTab key={`${study.id} ${tab}`} study={study} tab={tab} />;
  return <MeshCheckOfStudy key={study.id} study={study} />;
});

function MeshCheckOfStudy({ study }: { study: Study }) {
  const { select } = useWorkspace();
  const answer = useWorkspaceState(select.answer);
  const comparesTwo = useWorkspaceState(select.comparesTwoMeshes);
  return study.type === "static_stress" && !comparesTwo ? <MeshCheckTab study={study} /> : <TwoMeshesTab study={study} answer={answer} />;
}

function RunsOfStudy({ study }: { study: Study }) {
  const { store, select, comparison: { open, close, choose } } = useWorkspace();
  const strength = useWorkspaceState((state) => strengthText(select.safetyFactorBasis(state)));
  const project = useWorkspaceState((state) => state.document.project)!;
  const readFrom = useWorkspaceState(useMemo(() => (state: WorkspaceState) => runsReadFrom(state, study.id), [study.id]), shallowEqual);
  const shownRunId = useWorkspaceState((state) => sessionOf(state)?.runId);
  const comparison = useWorkspaceState((state) => state.comparison);
  const [onRecord, setOnRecord] = useState<RunsOnRecord>();
  useEffect(() => {
    let isLatest = true;
    // Without them the figures of the whole part stay, which every run keeps.
    void runsOnRecord(store.getState(), study.id).then((read) => { if (isLatest) setOnRecord(read); }, () => undefined);
    return () => { isLatest = false; };
  }, [readFrom, store, study.id]);
  return (
    <RunsTab
      project={project}
      study={study}
      shownRunId={shownRunId}
      judged={study.type === "static_stress" ? onRecord?.judged : undefined}
      strength={strength}
      pictured={onRecord?.pictured}
      compared={comparison ? [comparison.left.runId, comparison.right.runId] : undefined}
      onCompare={(older, newer) => open({ left: { studyId: study.id, runId: older }, right: { studyId: study.id, runId: newer } })}
      onReplace={(runId) => choose("right", { studyId: study.id, runId })}
      onStopComparing={close}
    />
  );
}

/** What the figures of the runs are judged by, and their pictures. A name that is typed is none of it. */
function runsReadFrom({ document: { project, displayModel }, results, copiesWritten }: WorkspaceState, studyId: string) {
  const { runHistory, convergenceRecords, customMaterials, unitSystem, studies } = project!;
  const { name: _name, runs: _runs, ...setup } = studies.find(({ id }) => id === studyId) ?? {} as Study;
  return { ...setup, runHistory, convergenceRecords, customMaterials, unitSystem, displayModel, copiesWritten, session: results[studyId] };
}
