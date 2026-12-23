import { AlertTriangle } from "lucide-react";
import { useMemo, useState } from "react";
import type { Study } from "@openfea/schema";
import { elementMeasures, elementsOfBar } from "../../elementShapes";
import { foldedElementsText, formatMeshQualityValue, meshQualityElementLabel, meshQualityMetricRows, type MeshQualityMetricRow } from "../../meshQualityDisplay";
import { meshArtifacts } from "../../state/derived";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";

/** How well the elements of the mesh are shaped, and where the others are. */
export function ElementShapesTab({ study }: { study: Study }) {
  const summary = study.meshSettings.summary;
  const { markElements } = useWorkspace().viewer;
  const markedBy = useWorkspaceState((state) => state.viewer.markedElements?.by);
  const [chosen, setChosen] = useState<MeshQualityMetricRow["key"]>();
  const model = meshArtifacts(study)?.actualCoreModel?.model;
  const quality = summary?.qualityMetrics;
  const rows = quality ? meshQualityMetricRows(quality) : [];
  const row = rows.find(({ key }) => key === chosen) ?? rows.reduce<MeshQualityMetricRow | undefined>((worst, next) => (worst && worst.flagged >= next.flagged ? worst : next), undefined);
  // Only what a bar is asked for needs the measure of every element.
  const measuresOf = useMemo(() => {
    let measures: number[] | undefined;
    const measure = row?.key;
    return () => (measures ??= model && measure ? elementMeasures(model, measure) : []);
  }, [model, row?.key]);
  if (!quality || !row) return summary?.source === "wasm_gmsh" || summary?.source === "core_solver" ? <p className="sheet-empty">The shapes of this mesh were not measured. Make the mesh again to see them.</p> : <NoMesh />;

  const worst = quality.worstElements;
  const poor = quality.flagged.any;
  const folded = foldedElementsText(quality);
  const mark = (by: string, indices: readonly number[]) => markElements(markedBy === by ? null : { by, indices });
  return (
    <div className="shapes-tab">
      <ShapeHistogram row={row} markedBy={markedBy} onMark={model ? (bar) => mark(barName(row.key, bar), elementsOfBar(measuresOf(), row.stats.histogram, bar)) : undefined} />
      <div className="shapes-side">
        <p><strong>{meshQualityElementLabel(quality)}, {poor ? `${poor.toLocaleString()} of them ${poor === 1 ? "is" : "are"} poor.` : "none of them poor."}</strong></p>
        {folded ? <p className="panel-warning"><AlertTriangle size={16} />{folded}</p> : <p>The limits are warning levels. They do not stop a run, but stress is least reliable where elements are poor.</p>}
        {model && worst.length ? (
          <button className="secondary" type="button" aria-pressed={markedBy === "worst"} onClick={() => mark("worst", worst)}>
            {worst.length === 1 ? "Show worst element" : `Show worst ${worst.length} elements`}
          </button>
        ) : null}
        <p className="muted">{model ? "Or pick a bar to see its elements on the part." : "Make the mesh to see the elements on the part. A mesh is not kept in the project file."}</p>
      </div>
      <table className="sheet-table" aria-label="Measures of the element shapes">
        <thead><tr><th scope="col">Measure</th><th scope="col" className="is-number">Worst</th><th scope="col" className="is-number">Worst 5%</th><th scope="col" className="is-number">Median</th><th scope="col" className="is-number">Limit</th><th scope="col" className="is-number">Past it</th></tr></thead>
        <tbody>
          {rows.map(({ key, label, ideal, unit, stats, thresholdLabel, flagged }) => (
            <tr key={key}>
              <th scope="row"><button className="text-button" type="button" aria-pressed={key === row.key} onClick={() => setChosen(key)}>{label}</button><small>{ideal}</small></th>
              <td className="is-number">{formatMeshQualityValue(stats.worst, unit)}</td>
              <td className="is-number">{formatMeshQualityValue(stats.p5, unit)}</td>
              <td className="is-number">{formatMeshQualityValue(stats.median, unit)}</td>
              <td className="is-number">{thresholdLabel}</td>
              <td className="is-number">{flagged.toLocaleString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A result that came with a file knows how many of its elements are poor, but not where. */
function NoMesh() {
  const { runs, select } = useWorkspace();
  const solved = useWorkspaceState((state) => select.resultData(state)?.summary.solveRecord?.mesh);
  const canRun = useWorkspaceState(select.canRun);
  if (!solved?.flaggedElements) return <p className="sheet-empty">{solved ? "The mesh behind this result was not kept here. The shapes of its elements are measured when you make the mesh under Mesh." : "This study has no mesh here yet. The shapes of its elements are measured when it is made."}</p>;
  return (
    <div className="sheet-empty">
      <p>{`${solved.flaggedElements.toLocaleString()} of the ${solved.elements.toLocaleString()} elements behind this result are poorly shaped. The mesh is not kept in the project file. Run again to see where they are.`}</p>
      <button className="secondary" type="button" disabled={!canRun} onClick={() => void runs.start()}>Run again</button>
    </div>
  );
}

const barName = (measure: string, bar: number) => `${measure} ${bar}`;

/** One bar for each step of the measure. The arrow keys go from bar to bar. */
function ShapeHistogram({ row: { key, label, unit, stats: { histogram: { min, max, counts } }, lowerIsWorse, threshold, flagged }, markedBy, onMark }: { row: MeshQualityMetricRow; markedBy: string | undefined; onMark?: (bar: number) => void }) {
  const [near, setNear] = useState<number>();
  const highest = Math.max(1, ...counts);
  const width = (max - min) / counts.length;
  const marked = counts.findIndex((_, bar) => markedBy === barName(key, bar));
  const filled = counts.flatMap((count, bar) => (count ? [bar] : []));
  const entry = marked >= 0 ? marked : filled[lowerIsWorse ? 0 : filled.length - 1];
  const at = (share: number) => formatMeshQualityValue(min + share * (max - min), unit);
  const describe = (bar: number) => `${at(bar / counts.length)} to ${at((bar + 1) / counts.length)}: ${counts[bar]!.toLocaleString()} ${counts[bar] === 1 ? "element" : "elements"}`;
  const shown = near ?? (marked >= 0 ? marked : undefined);
  return (
    <figure className="shapes-chart">
      <figcaption>
        <strong>{label}</strong>
        <span>{shown === undefined ? `${flagged.toLocaleString()} past the limit` : describe(shown)}</span>
      </figcaption>
      <div className="shapes-plot">
        <div className="shapes-bars" role="group" aria-label={`${label}, elements in each step`} onPointerLeave={() => setNear(undefined)}
          onKeyDown={(event) => {
            const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
            if (!step) return;
            event.preventDefault();
            const place = filled.indexOf(Number((event.target as HTMLElement).dataset.bar)) + step;
            event.currentTarget.querySelector<HTMLElement>(`[data-bar="${filled[Math.min(filled.length - 1, Math.max(0, place))]}"]`)?.focus();
          }}>
          {counts.map((count, bar) => {
            const isPast = lowerIsWorse ? min + (bar + 1) * width <= threshold + 1e-9 : min + bar * width >= threshold - 1e-9;
            return (
              <button key={bar} type="button" data-bar={bar} data-past={isPast || undefined} disabled={!count || !onMark} tabIndex={bar === entry ? 0 : -1} aria-pressed={bar === marked}
                aria-label={`${describe(bar)}${isPast ? ", past the limit" : ""}`} onClick={() => onMark?.(bar)} onPointerEnter={() => setNear(bar)} onFocus={() => setNear(bar)} onBlur={() => setNear(undefined)}>
                <span style={{ height: count ? `max(3px, ${(count / highest) * 100}%)` : 0 }} />
              </button>
            );
          })}
          <i className="shapes-limit" style={{ left: `${((threshold - min) / (max - min)) * 100}%` }}><span>{`Limit ${Number(threshold.toPrecision(4))}${unit}`}</span></i>
        </div>
        <p className="shapes-axis" aria-hidden="true"><span>{at(0)}{lowerIsWorse ? ", worse" : ""}</span><span>{at(1)}{lowerIsWorse ? "" : ", worse"}</span></p>
      </div>
    </figure>
  );
}
