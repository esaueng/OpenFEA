import { compareParts } from "../../state/comparison";
import { useWorkspaceState } from "../../state/workspace";
import { ShownMenus } from "./ShownMenu";
import "../../styles/results.css";

/** Over the part of a phone, which has no bar of its own for it: what the part shows, or what is compared. */
export function ResultBar() {
  const isComparing = useWorkspaceState((state) => state.comparison !== null);
  if (!isComparing) return <div className="shown-bar" data-over-part><ShownMenus /></div>;
  const { CompareBar } = compareParts();
  return <CompareBar />;
}
