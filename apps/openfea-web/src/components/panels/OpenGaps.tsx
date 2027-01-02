import { Wrench } from "lucide-react";
import type { Project, Study } from "@openfea/schema";
import { stepGeometryMetadataForProject } from "../../stepGeometryState";
import { PanelWarning } from "./PanelChrome";
import type { RightPanelProps } from "./RightPanelProps";

/** Says that the part is not closed, and offers to close it where that can be done. A part that was meshed is closed. */
export function OpenGaps({ project, study, onRepairModel, isRepairingModel = false }: { project: Project; study: Study } & Pick<RightPanelProps, "onRepairModel" | "isRepairingModel">) {
  const { status, message, inspection } = stepGeometryMetadataForProject(project) ?? {};
  if (study.meshSettings.summary?.artifacts?.actualCoreModel) return null;
  if (status === "unrepairable" || status === "invalid") {
    return <PanelWarning role="alert">{message ?? "The part is not closed, and its gaps cannot be closed here. Export it again from your CAD program as a solid body."}</PanelWarning>;
  }
  if (status !== "repairable") return null;
  return (
    <>
      <PanelWarning role="alert">{message ?? "The part has gaps between its faces, so it is not a closed solid yet."}</PanelWarning>
      <button className="outline-action wide" type="button" onClick={onRepairModel} disabled={isRepairingModel || !onRepairModel}>
        <Wrench size={16} aria-hidden="true" />
        {isRepairingModel ? "Closing the gaps…" : "Close the gaps"}
      </button>
      <p className="panel-copy">{inspection?.issue === "inside_out" ? "Nothing else of the shape is changed." : "Small gaps are sewn and open edges may get a new face."} Check the shape afterwards. Everything placed on its faces is taken off.</p>
    </>
  );
}
