import type { NonlinearSummary, Study } from "@openfea/schema";
import { formatPercent } from "../../meshConvergenceAnalysis";
import { showContact } from "../../state/answerActions";
import { selectionOfRefs } from "../../state/navigation";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { forceForUnits, formatResultNumber, lengthForUnits, stressForUnits } from "../../unitDisplay";
import { ChoiceTable, headIn } from "./ChoiceTable";

/** Results of an earlier version have the two parts of the force only as one. */
type Contact = NonNullable<NonlinearSummary["contacts"]>[number] & { normalForce?: readonly number[]; frictionForce?: readonly number[] };

/** In mm. What is left between faces that touch is rounding of the solver. */
const SMALLEST_GAP = 1e-5;

/** What each contact of a static study carries and how it touches. Forces are stored in N, pressures in MPa and gaps in mm. */
export function ContactsTab({ study, contacts }: { study: Study; contacts: readonly Contact[] }) {
  const workspace = useWorkspace();
  const unitSystem = useWorkspaceState(workspace.select.unitSystem);
  const marked = useWorkspaceState((state) => contacts.findIndex(({ source, target }) => {
    const { primaryFaceId, extraRefs } = selectionOfRefs(study, [source, target]);
    return !state.comparison && state.selection.primaryFaceId === primaryFaceId && state.selection.extraRefs.join() === extraRefs.join();
  }));
  if (!contacts.length) return <p className="sheet-empty">Contacts differ from load case to load case. Choose one over the part to see them.</p>;

  const nameOf = (id: string) => study.namedSelections.find((selection) => selection.id === id)?.name ?? id;
  const size = (force: readonly number[]) => formatResultNumber(forceForUnits(Math.hypot(...force), "N", unitSystem).value);
  const [force, stress, length] = [forceForUnits(1, "N", unitSystem).units, stressForUnits(1, "MPa", unitSystem).units, lengthForUnits(1, "mm", unitSystem).units];
  const isSplit = contacts.some(({ normalForce }) => normalForce);
  const columns: Array<{ head: ReturnType<typeof headIn>; cell: (contact: Contact) => string }> = [
    { head: headIn(isSplit ? "Pushes" : "Force", force), cell: ({ normalForce, force: whole }) => size(normalForce ?? whole) },
    ...(contacts.some(({ frictionForce }) => frictionForce) ? [{ head: headIn("Sideways", force), cell: ({ frictionForce }: Contact) => (frictionForce ? size(frictionForce) : "–") }] : []),
    { head: "Touching", cell: ({ areaInContact, totalArea }) => (totalArea > 0 ? formatPercent(areaInContact / totalArea) : "–") },
    { head: headIn("Highest pressure", `${stress}, not judged`), cell: ({ maximumPressure }) => formatResultNumber(stressForUnits(maximumPressure, "MPa", unitSystem).value) },
    { head: headIn("Largest gap", length), cell: ({ maximumGap }) => (maximumGap < SMALLEST_GAP ? "none" : formatResultNumber(lengthForUnits(maximumGap, "mm", unitSystem).value)) },
    ...(contacts.some(({ slidingFraction }) => slidingFraction !== undefined) ? [{ head: "Sliding", cell: ({ slidingFraction }: Contact) => (slidingFraction === undefined ? "–" : formatPercent(slidingFraction)) }] : [])
  ];
  return (
    <div className="numbers">
      <ChoiceTable
        label="Contacts"
        head="Contact"
        columns={columns}
        rows={contacts.map((contact, index) => ({ id: index, name: `${nameOf(contact.source)} on ${nameOf(contact.target)}`, cells: columns.map(({ cell }) => cell(contact)) }))}
        shownId={marked < 0 ? null : marked}
        onShow={(id) => showContact(workspace, id === marked ? [] : [contacts[Number(id)]!.source, contacts[Number(id)]!.target])}
      />
      <p className="muted">Choose a contact to mark its faces on the part. The highest pressure is not judged: at the rim of a contact it grows with every finer mesh.</p>
    </div>
  );
}
