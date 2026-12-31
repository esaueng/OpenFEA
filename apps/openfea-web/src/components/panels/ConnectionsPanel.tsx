import "../../styles/connections.css";
import { useId } from "react";
import { Eye, ScanSearch, X } from "lucide-react";
import type { MeshConnection } from "@openfea/schema";
import { CONNECTION_DEFINITIONS, CONNECTION_TYPES, STUDY_TYPES, type ConnectionType } from "@openfea/study-core";
import { bodyOfSelection, connectionProblem, EMPTY_CONNECTION_PAIR, isConnected, withConnectionType, type ConnectionPair } from "../../connections";
import { inPointerWords } from "../../hooks/useMediaQuery";
import { selectionDisplayName } from "../../selectionLabels";
import { MenuButton } from "../ui/PopupMenu";
import { ContactBehavior } from "./ContactBehavior";
import { Panel, SectionTitle } from "./PanelChrome";
import type { RightPanelProps } from "./RightPanelProps";
import { useOpenEdit } from "./useOpenEdit";

const SIDES = ["First face", "Second face"] as const;

/** How the bodies of an assembly are held to each other. Two faces are connected once the second one is chosen. */
export function ConnectionsPanel({ project, study, displayModel, modelBodies = [], connectionPair = EMPTY_CONNECTION_PAIR, connectionType: type = "tie", onConnectionPairChange, onConnectionTypeChange, onConnectionsChange, onConnectTouchingFaces }: RightPanelProps) {
  const helpId = useId();
  const thermal = STUDY_TYPES[study.type].physics === "thermal";
  const helpFor = (kind: ConnectionType) => CONNECTION_DEFINITIONS[kind][thermal ? "thermalHelp" : "help"];
  const nameOf = (ref: string) => selectionDisplayName(study, displayModel, ref, project.unitSystem);
  const describe = (ref: string) => [bodyOfSelection(study, modelBodies, ref)?.label, nameOf(ref)].filter(Boolean).join(" · ");
  // By body; faces of several bodies, or of an unknown one, come first.
  const bodyOrder = (ref: string) => modelBodies.findIndex(({ id }) => id === bodyOfSelection(study, modelBodies, ref)?.id);
  const faces = study.namedSelections.filter(({ entityType }) => entityType === "face").sort((left, right) => bodyOrder(left.id) - bodyOrder(right.id));
  const problem = connectionProblem(study, modelBodies, connectionPair);
  const connected = isConnected(study, connectionPair);
  // A finished run does not open its results over a pair that is being chosen.
  useOpenEdit(connectionPair.some(Boolean) && !connected ? {} : null);
  const replace = (changed: MeshConnection) => onConnectionsChange?.(study.contacts.map((connection) => (connection.id === changed.id ? changed : connection)));

  return (
    <Panel step="connections" title="Connections" helper="How the bodies hold together. Without connections, bodies that touch are joined into one part. Once a study has a tie or contact, every body needs one.">
      {study.contacts.length > 0 && (
        <ul className="panel-rows connection-list" aria-label="Connections in this study">
          {study.contacts.map((connection) => {
            const isShown = connectionPair[0] === connection.source && connectionPair[1] === connection.target;
            const pair = `${describe(connection.source)} and ${describe(connection.target)}`;
            return (
              <li key={connection.id}>
                <select aria-label={`Connection type between ${pair}`} value={connection.type} disabled={!onConnectionsChange} onChange={(event) => replace(withConnectionType(connection, event.currentTarget.value as ConnectionType))}>
                  <TypeOptions />
                </select>
                <button className="remove-glyph" type="button" title="Show these faces on the part" aria-label={`Show the faces between ${pair}`} aria-pressed={isShown} onClick={() => onConnectionPairChange?.(isShown ? EMPTY_CONNECTION_PAIR : [connection.source, connection.target])}><Eye size={15} aria-hidden="true" /></button>
                <button className="remove-glyph" type="button" title="Remove" aria-label={`Remove the connection between ${pair}`} onClick={() => onConnectionsChange?.(study.contacts.filter((candidate) => candidate.id !== connection.id))}><X size={15} aria-hidden="true" /></button>
                <small>{describe(connection.source)}</small>
                <small>{describe(connection.target)}</small>
                {connection.type === "contact" && !connection.separation && !thermal && <small title="A stiff layer holds the faces together, so they can overlap very slightly. Small sliding only.">Penalty contact (approximation)</small>}
                {connection.type === "contact" && <ContactBehavior study={study} contact={connection} onChange={onConnectionsChange && replace} />}
              </li>
            );
          })}
        </ul>
      )}
      <SectionTitle>Add connections</SectionTitle>
      <label className="field">
        Type
        <select value={type} aria-describedby={helpId} onChange={(event) => onConnectionTypeChange?.(event.currentTarget.value as ConnectionType)}><TypeOptions /></select>
      </label>
      <p className="field-note" id={helpId}>{helpFor(type)}</p>
      <button className="secondary wide" type="button" disabled={!onConnectTouchingFaces} onClick={() => onConnectTouchingFaces?.(type)}><ScanSearch size={16} />Add wherever bodies touch</button>
      <p className="connection-or">or between two faces</p>
      {SIDES.map((label, side) => (
        <div className="field" key={label}>
          <span>{label}</span>
          <strong className="connection-face">{connectionPair[side] ? describe(connectionPair[side]) : "Not chosen"}</strong>
          <MenuButton className="outline-action" label={`Choose the ${label.toLowerCase()}`} items={() => faces.map(({ id }) => ({ id, label: describe(id), run: () => onConnectionPairChange?.(withSide(connectionPair, side, id)) }))}>Choose</MenuButton>
        </div>
      ))}
      <p className="field-note">{inPointerWords("Click the two faces on the part, or choose them here. They are connected with the second one.")}</p>
      {problem && <p className="field-error" role="alert">{problem}</p>}
      {connected && <p className="field-note">These faces are already connected.</p>}
      {!thermal && <p className="field-note connection-method">Ties and contacts are held by very stiff springs between the faces, so a tiny gap or overlap remains. The two meshes do not have to match.</p>}
    </Panel>
  );
}

function withSide(pair: ConnectionPair, side: number, ref: string): ConnectionPair {
  return side === 0 ? [ref, pair[1]] : [pair[0], ref];
}

function TypeOptions() {
  return CONNECTION_TYPES.map((type) => <option key={type} value={type}>{CONNECTION_DEFINITIONS[type].label}</option>);
}
