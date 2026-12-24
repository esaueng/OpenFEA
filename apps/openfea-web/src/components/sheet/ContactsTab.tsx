import type { NonlinearSummary, Study } from "@openfea/schema";
import { PRESSURE_NOTE, contactColumns, contactName } from "../../state/analysisTables";
import { showContact } from "../../state/answerActions";
import { selectionOfRefs } from "../../state/navigation";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { ChoiceTable, headIn } from "./ChoiceTable";

type Contact = NonNullable<NonlinearSummary["contacts"]>[number];

/** What each contact of a static study carries and how it touches. */
export function ContactsTab({ study, contacts }: { study: Study; contacts: readonly Contact[] }) {
  const workspace = useWorkspace();
  const unitSystem = useWorkspaceState(workspace.select.unitSystem);
  const marked = useWorkspaceState((state) => contacts.findIndex(({ source, target }) => {
    const { primaryFaceId, extraRefs } = selectionOfRefs(study, [source, target]);
    return !state.comparison && state.selection.primaryFaceId === primaryFaceId && state.selection.extraRefs.join() === extraRefs.join();
  }));
  if (!contacts.length) return <p className="sheet-empty">Contacts differ from load case to load case. Choose one over the part to see them.</p>;

  const columns = contactColumns(contacts, unitSystem);
  return (
    <div className="numbers">
      <ChoiceTable
        label="Contacts"
        head="Contact"
        columns={columns.map(({ name, units }) => ({ head: headIn(name, units) }))}
        rows={contacts.map((contact, index) => ({ id: index, name: contactName(study, contact), cells: columns.map(({ cell }) => cell(contact)) }))}
        shownId={marked < 0 ? null : marked}
        onShow={(id) => showContact(workspace, id === marked ? [] : [contacts[Number(id)]!.source, contacts[Number(id)]!.target])}
      />
      <p className="muted">{`Choose a contact to mark its faces on the part. ${PRESSURE_NOTE}`}</p>
    </div>
  );
}
