import type { NonlinearSummary, StructuralResultSummary } from "@openfea/schema";
import { formatPercent } from "../../../meshConvergenceAnalysis";
import { formatPlasticStrain, largestStrainLabel } from "../../../resultAssessment";
import { forceForUnits, formatResultMetric, lengthForUnits, stressForUnits, type UnitSystem } from "../../../unitDisplay";
import { Info } from "../PanelChrome";
import { ResultPart } from "./ResultPanelParts";

/** What contact and yielding did to a static result; quantities are stored in N, mm and MPa. */
export function NonlinearResultDetails({ summary, unitSystem, surfaceName }: { summary: StructuralResultSummary & { nonlinear: NonlinearSummary }; unitSystem: UnitSystem; surfaceName: (surface: string) => string }) {
  const { contacts = [], plasticity } = summary.nonlinear;
  const metric = ({ value, units }: { value: number; units: string }) => formatResultMetric(value, units);
  return (
    <>
      {plasticity && (
        <ResultPart title="Yielding">
          <Info label={largestStrainLabel(summary)} value={formatPlasticStrain(plasticity.maxPlasticStrain)} />
          <Info label="Yielded elements" value={`${plasticity.yieldedElements.toLocaleString()} of ${plasticity.elementCount.toLocaleString()}`} />
        </ResultPart>
      )}
      {contacts.map((contact) => (
        <ResultPart title={`Contact of ${surfaceName(contact.source)} on ${surfaceName(contact.target)}`} key={`${contact.source}:${contact.target}`}>
          <Info label="Force carried" value={metric(forceForUnits(Math.hypot(...contact.force), "N", unitSystem))} />
          <Info label="Highest pressure" value={metric(stressForUnits(contact.maximumPressure, "MPa", unitSystem))} />
          {contact.totalArea > 0 && <Info label="Area touching" value={formatPercent(contact.areaInContact / contact.totalArea)} />}
          <Info label="Largest gap" value={metric(lengthForUnits(contact.maximumGap, "mm", unitSystem))} />
          {contact.slidingFraction !== undefined && <Info label="Contact area sliding" value={formatPercent(contact.slidingFraction)} />}
        </ResultPart>
      ))}
    </>
  );
}
