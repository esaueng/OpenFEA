import { memo } from "react";
import type { Study } from "@openfea/schema";
import { sessionOf, type SheetTab } from "../../state/workspaceState";
import { useWorkspaceState } from "../../state/workspace";
import { ElementShapesTab } from "./ElementShapesTab";
import { LoadCasesTab } from "./LoadCasesTab";
import { LogTab } from "./LogTab";
import { MeshCheckTab } from "./MeshCheckTab";
import { RunsTab } from "./RunsTab";
import "../../styles/sheet-tables.css";

/** What a tab of the sheet shows. Only the log is about no study. */
export const SheetContents = memo(function SheetContents({ tab, study }: { tab: SheetTab; study: Study | null }) {
  if (tab === "log" || !study) return <LogTab />;
  if (tab === "loads_and_cases") return <LoadCasesTab key={study.id} study={study} />;
  if (tab === "runs") return <RunsOfStudy key={study.id} study={study} />;
  if (tab === "element_shapes") return <ElementShapesTab study={study} />;
  if (study.type === "static_stress") return <MeshCheckTab key={study.id} study={study} />;
  return <p className="sheet-empty">Finer meshes can be compared for static stress studies only. For this study, make the mesh finer and run again: the runs stand side by side under Runs.</p>;
});

function RunsOfStudy({ study }: { study: Study }) {
  const project = useWorkspaceState((state) => state.document.project)!;
  const shownRunId = useWorkspaceState((state) => sessionOf(state)?.runId);
  return <RunsTab project={project} study={study} shownRunId={shownRunId} />;
}
