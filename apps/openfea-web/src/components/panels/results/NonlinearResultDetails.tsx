import type { NonlinearSummary } from "@openfea/schema";
import { formatPercent } from "../../../meshConvergenceAnalysis";
import { formatPlasticStrain } from "../../../resultAssessment";
import { forceForUnits, formatResultMetric, lengthForUnits, stressForUnits, type UnitSystem } from "../../../unitDisplay";
import { Info, SectionTitle } from "../PanelChrome";

/** What contact and yielding did to a static result; quantities are stored in N, mm and MPa. */
export function NonlinearResultDetails({ nonlinear, unitSystem, surfaceName }: { nonlinear: NonlinearSummary; unitSystem: UnitSystem; surfaceName: (surface: string) => string }) {
  const { contacts = [], plasticity } = nonlinear;
  const metric = ({ value, units }: { value: number; units: string }) => formatResultMetric(value, units);
  return (
    <>
      {plasticity && (
        <>
          <SectionTitle>Yielding</SectionTitle>
          <div className="summary-box">
            <Info label="Largest plastic strain" value={formatPlasticStrain(plasticity.maxPlasticStrain)} />
            <Info label="Yielded elements" value={`${plasticity.yieldedElements.toLocaleString()} of ${plasticity.elementCount.toLocaleString()}`} />
          </div>
        </>
      )}
      {contacts.length > 0 && <SectionTitle>Contact</SectionTitle>}
      {contacts.map((contact) => (
        <div className="summary-box" key={`${contact.source}:${contact.target}`}>
          <Info label="Pair" value={`${surfaceName(contact.source)} on ${surfaceName(contact.target)}`} />
          <Info label="Force carried" value={metric(forceForUnits(Math.hypot(...contact.force), "N", unitSystem))} />
          <Info label="Highest pressure" value={metric(stressForUnits(contact.maximumPressure, "MPa", unitSystem))} />
          {contact.totalArea > 0 && <Info label="Area touching" value={formatPercent(contact.areaInContact / contact.totalArea)} />}
          <Info label="Largest gap" value={metric(lengthForUnits(contact.maximumGap, "mm", unitSystem))} />
          {contact.slidingFraction !== undefined && <Info label="Contact area sliding" value={formatPercent(contact.slidingFraction)} />}
        </div>
      ))}
    </>
  );
}
