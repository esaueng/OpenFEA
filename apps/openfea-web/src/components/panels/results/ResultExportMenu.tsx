import { ChevronDown, FileDown } from "lucide-react";
import { MenuButton, type PopupMenuItem } from "../../ui/PopupMenu";
import type { RightPanelProps } from "../RightPanelProps";

export type ResultExportMenuSource = Pick<RightPanelProps, "onGenerateReport" | "onExportResultPng" | "onExportResultHtml" | "onExportResultData" | "onSaveProject" | "reportBusy" | "pngExportBusy" | "htmlExportBusy" | "dataExportBusy" | "reportDisabled">;

/** What the button says while a download is made. */
export function exportAtWork({ reportBusy, pngExportBusy, htmlExportBusy, dataExportBusy }: ResultExportMenuSource): string | undefined {
  if (reportBusy) return "Making the report…";
  if (pngExportBusy) return "Making the picture…";
  if (htmlExportBusy) return "Making the page…";
  if (dataExportBusy) return dataExportBusy === "csv" ? "Making the table…" : "Making the ParaView file…";
  return undefined;
}

/** Every download of a result. `scope` is what the files of values hold. */
export function resultExportItems(source: ResultExportMenuSource, scope: "state" | "mode"): PopupMenuItem[] {
  const { onGenerateReport, onExportResultPng, onExportResultHtml, onExportResultData, onSaveProject, reportDisabled } = source;
  const isBusy = exportAtWork(source) !== undefined;
  const unavailable = isBusy ? "Another file is being made." : reportDisabled ? "Only with the results of a finished run of the study as it is now." : undefined;
  const values = scope === "mode" ? "Of the shape on the part" : "Of the result on the part";
  return [
    ...(onGenerateReport ? [{ id: "report", label: "Report (PDF)", unavailable, run: () => void onGenerateReport() }] : []),
    ...(onExportResultPng && scope === "state" ? [{ id: "png", label: "Picture (PNG)", unavailable, run: () => void onExportResultPng() }] : []),
    ...(onExportResultHtml && scope === "state" ? [{ id: "html", label: "Page to open offline (HTML)", unavailable, run: () => void onExportResultHtml() }] : []),
    ...(onExportResultData ? [
      { id: "csv", label: "Table of values (CSV)", detail: values, unavailable, run: () => void onExportResultData("csv") },
      { id: "vtu", label: "ParaView (VTU)", detail: values, unavailable, run: () => void onExportResultData("vtu") }
    ] : []),
    // The project does not need a settled result, so a run does not hold it back.
    ...(onSaveProject ? [{ id: "project", label: "Project file", detail: "The part, its studies and their results", unavailable: isBusy ? unavailable : undefined, run: () => void onSaveProject() }] : [])
  ];
}

export function ResultExportMenu({ scope, ...source }: ResultExportMenuSource & { scope: "state" | "mode" }) {
  const items = resultExportItems(source, scope);
  if (!items.length) return null;
  const label = exportAtWork(source) ?? "Export";
  return (
    <MenuButton className="secondary wide" label={label} menuLabel="Export" disabled={items.every(({ unavailable }) => unavailable) && label === "Export"} items={() => items}>
      <FileDown size={16} aria-hidden="true" />{label}<ChevronDown size={16} aria-hidden="true" />
    </MenuButton>
  );
}
