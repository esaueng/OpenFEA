import type { MeshConnection, Study } from "@openfea/schema";
import type { ConnectionType } from "@openfea/study-core";
import { bodyIdForFace, type ModelBody } from "./modelBodies";
import { selectionFaceIds } from "./namedSelections";

/** The two sides of a connection being set up, as selection refs. */
export type ConnectionPair = readonly [string | null, string | null];

export const EMPTY_CONNECTION_PAIR: ConnectionPair = [null, null];

/** A picked face fills the first free side. Picking a chosen face frees it; a third face starts over. */
export function pickConnectionFace(pair: ConnectionPair, ref: string): ConnectionPair {
  const [first, second] = pair;
  if (ref === first) return [null, second];
  if (ref === second) return [first, null];
  if (!first) return [ref, second];
  return second ? [ref, null] : [first, ref];
}

export function newConnection(type: ConnectionType, source: string, target: string): MeshConnection {
  return withConnectionType({ id: `connection-${crypto.randomUUID()}`, type, source, target, kinematics: "small_sliding", status: "ready" }, type);
}

/** The same two faces joined another way. What only a contact has does not outlive it. */
export function withConnectionType(connection: MeshConnection, type: ConnectionType): MeshConnection {
  const { formulation: _formulation, separation, frictionCoefficient, ...joined } = connection;
  if (type !== "contact") return { ...joined, type };
  return {
    ...joined,
    type,
    formulation: "frictionless",
    ...(separation !== undefined ? { separation } : {}),
    ...(frictionCoefficient !== undefined ? { frictionCoefficient } : {})
  };
}

/** The one body a selection lies on, or undefined when it is unknown or not one. */
export function bodyOfSelection(study: Study, bodies: readonly ModelBody[], ref: string): ModelBody | undefined {
  const ids = new Set(selectionFaceIds(study, ref).map((faceId) => bodyIdForFace(bodies, faceId)));
  return ids.size === 1 ? bodies.find((body) => ids.has(body.id)) : undefined;
}

/** Whether the study already connects these two selections, in either order. */
export function isConnected(study: Pick<Study, "contacts">, [first, second]: ConnectionPair): boolean {
  return study.contacts.some(({ source, target }) => (source === first && target === second) || (source === second && target === first));
}

/** Why two selections cannot be connected, or null when they can. */
export function connectionProblem(study: Study, bodies: readonly ModelBody[], [first, second]: ConnectionPair): string | null {
  if (!first || !second) return null;
  const faces = new Set(selectionFaceIds(study, first));
  if (first === second || selectionFaceIds(study, second).some((faceId) => faces.has(faceId))) return "Choose two different faces.";
  const body = bodyOfSelection(study, bodies, first);
  if (body && body === bodyOfSelection(study, bodies, second)) return `Both faces belong to ${body.label}. Choose faces of two bodies.`;
  return null;
}
