import type { ReactNode } from "react";
import type { DisplayFace } from "@openfea/schema";
import { managedNamedSelections, selectionFaceIds } from "../../../namedSelections";
import { MenuButton } from "../../ui/PopupMenu";
import { faceText, type EntryContext } from "./entryText";

/** The faces of the part in a menu, for whoever does not click them in the view. With `onName` the names the user gave lead it. */
export function FaceMenu({ label, context: { study, displayModel, unitSystem }, except = [], onFace, onName, children }: {
  label: string;
  context: EntryContext;
  /** Faces that are not offered. */
  except?: readonly string[];
  onFace: (face: DisplayFace) => void;
  onName?: (selectionId: string) => void;
  children?: ReactNode;
}) {
  const items = () => [
    ...(onName ? managedNamedSelections(study).map(({ id, name }) => {
      const count = selectionFaceIds(study, id).length;
      return { id, label: `${name} (${count} ${count === 1 ? "face" : "faces"})`, run: () => onName(id) };
    }) : []),
    ...displayModel.faces.filter(({ id }) => !except.includes(id)).map((face) => ({ id: face.id, label: faceText(face, unitSystem), run: () => onFace(face) }))
  ];
  return <MenuButton className="outline-action" label={label} items={items}>{children}{label}</MenuButton>;
}
