import "../../styles/connections.css";
import { useId, useState } from "react";
import { Eye, Plus, ScanSearch, X } from "lucide-react";
import type { MeshConnection, Study } from "@openfea/schema";
import { CONNECTION_DEFINITIONS, CONNECTION_TYPES, STUDY_TYPES, type ConnectionType } from "@openfea/study-core";
import { bodyOfSelection, connectionProblem, EMPTY_CONNECTION_PAIR, isConnected, newConnection, withConnectionType, type ConnectionPair } from "../../connections";
import { selectionDisplayName } from "../../selectionLabels";
import { ContactBehavior } from "./ContactBehavior";
import { Panel, SectionTitle } from "./PanelChrome";
import type { RightPanelProps } from "./RightPanelProps";
import { useOpenEdit } from "./useOpenEdit";

const SIDES = ["First face", "Second face"] as const;

/** How the bodies of an assembly are held to each other. */
export function ConnectionsPanel({ project, study, displayModel, modelBodies = [], connectionPair = EMPTY_CONNECTION_PAIR, onConnectionPairChange, onConnectionsChange, onConnectTouchingFaces }: RightPanelProps) {
  const [type, setType] = useState<ConnectionType>("tie");
  const helpId = useId();
  const thermal = STUDY_TYPES[study.type].physics === "thermal";
  const helpFor = (kind: ConnectionType) => CONNECTION_DEFINITIONS[kind][thermal ? "thermalHelp" : "help"];
  const nameOf = (ref: string) => selectionDisplayName(study, displayModel, ref, project.unitSystem);
  const describe = (ref: string) => [bodyOfSelection(study, modelBodies, ref)?.label, nameOf(ref)].filter(Boolean).join(" · ");
  const problem = connectionProblem(study, modelBodies, connectionPair);
  const connected = isConnected(study, connectionPair);
  const [first, second] = connectionPair;
  const { noun } = CONNECTION_DEFINITIONS[type];
  const adds = first && second && !problem ? { noun, button: `Add ${noun}` } : undefined;
  // The faces of a connection the study has are only being looked at.
  useOpenEdit((first || second) && !connected ? { adds } : null);
  const replace = (changed: MeshConnection) => onConnectionsChange?.(study.contacts.map((connection) => (connection.id === changed.id ? changed : connection)));

  return (
    <Panel title="Connections" helper="How the bodies hold together. Without connections, bodies that touch are joined into one part. Once a study has a tie or contact, every body needs one.">
      {study.contacts.length > 0 && (
        <ul className="connection-list" aria-label="Connections in this study">
          {study.contacts.map((connection) => {
            const pair = `${describe(connection.source)} and ${describe(connection.target)}`;
            return (
              <li className="connection-card" key={connection.id}>
                <div className="connection-card-heading">
                  <select aria-label={`Connection type between ${pair}`} value={connection.type} disabled={!onConnectionsChange} onChange={(event) => replace(withConnectionType(connection, event.currentTarget.value as ConnectionType))}>
                    <TypeOptions />
                  </select>
                  <button className="remove-glyph" type="button" title="Show these faces in the model" aria-label={`Show the faces between ${pair}`} onClick={() => onConnectionPairChange?.([connection.source, connection.target])}><Eye size={15} /></button>
                  <button className="remove-glyph" type="button" title="Remove" aria-label={`Remove the connection between ${pair}`} onClick={() => onConnectionsChange?.(study.contacts.filter((candidate) => candidate.id !== connection.id))}><X size={15} /></button>
                </div>
                <small>{describe(connection.source)}</small>
                <small>{describe(connection.target)}</small>
                {connection.type === "contact" && !connection.separation && !thermal && <span className="result-tier-chip approximation" title="A stiff layer holds the faces together, so they can overlap very slightly. Small sliding only.">Penalty contact (approximation)</span>}
                {connection.type === "contact" && <ContactBehavior study={study} contact={connection} onChange={onConnectionsChange && replace} />}
              </li>
            );
          })}
        </ul>
      )}
      <SectionTitle>Add connections</SectionTitle>
      <label className="field">
        Type
        <select value={type} aria-describedby={helpId} onChange={(event) => setType(event.currentTarget.value as ConnectionType)}><TypeOptions /></select>
      </label>
      <p className="field-note connection-help" id={helpId}>{helpFor(type)}</p>
      <button className="secondary wide" type="button" disabled={!onConnectTouchingFaces} onClick={() => onConnectTouchingFaces?.(type)}><ScanSearch size={16} />Add wherever bodies touch</button>
      <p className="connection-or">or between two faces</p>
      {SIDES.map((label, side) => (
        <label className="field" key={label}>
          {label}
          <select value={connectionPair[side] ?? ""} onChange={(event) => onConnectionPairChange?.(withSide(connectionPair, side, event.currentTarget.value || null))}>
            <option value="">Pick a face in the model</option>
            <FaceOptions study={study} bodies={modelBodies} nameOf={nameOf} />
          </select>
        </label>
      ))}
      {problem && <p className="field-error" role="alert">{problem}</p>}
      {connected && <p className="field-note">These faces are already connected.</p>}
      <button className="outline-action wide" type="button" disabled={!first || !second || connected || Boolean(problem) || !onConnectionsChange} onClick={() => {
        if (first && second) onConnectionsChange?.([...study.contacts, newConnection(type, first, second)]);
      }}><Plus size={18} />Add {noun}</button>
      {!thermal && <p className="field-note connection-method">Ties and contacts are held by very stiff springs between the faces, so a tiny gap or overlap remains. The two meshes do not have to match.</p>}
    </Panel>
  );
}

function withSide(pair: ConnectionPair, side: number, ref: string | null): ConnectionPair {
  return side === 0 ? [ref, pair[1]] : [pair[0], ref];
}

function TypeOptions() {
  return CONNECTION_TYPES.map((type) => <option key={type} value={type}>{CONNECTION_DEFINITIONS[type].label}</option>);
}

/** The faces by body. Selections on several bodies, or on an unknown one, come first and ungrouped. */
function FaceOptions({ study, bodies, nameOf }: { study: Study; bodies: NonNullable<RightPanelProps["modelBodies"]>; nameOf: (ref: string) => string }) {
  const faces = study.namedSelections.filter((selection) => selection.entityType === "face").map(({ id }) => ({ id, body: bodyOfSelection(study, bodies, id) }));
  const options = (body: (typeof faces)[number]["body"]) => faces.filter((face) => face.body === body).map(({ id }) => <option key={id} value={id}>{nameOf(id)}</option>);
  return (
    <>
      {options(undefined)}
      {bodies.map((body) => <optgroup key={body.id} label={body.label}>{options(body)}</optgroup>)}
    </>
  );
}
