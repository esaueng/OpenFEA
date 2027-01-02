import { capitalize } from "./textCase";

/** "body 3" or "bodies 1, 2 and 4", as the app shows them. The numbers start at zero. */
export function bodyNames(bodies: readonly number[]): string {
  const all = [...bodies].sort((left, right) => left - right).map((body) => body + 1);
  return all.length === 1 ? `body ${all[0]}` : `bodies ${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;
}

/** Where something is in the file. */
export function placeText(at: readonly number[]): string {
  return `(${at.map((value) => Number(value.toFixed(2)) + 0).join(", ")}) mm`;
}

type BodyPlaces = ReadonlyArray<{ bodies: readonly [readonly number[], readonly number[]]; at: readonly number[] }>;

const MOST_NAMED = 12;

/** The first of them, and how many are left out. */
const shortened = (all: readonly string[]) => all.length > MOST_NAMED ? [...all.slice(0, MOST_NAMED - 1), `${all.length - MOST_NAMED + 1} more`] : all;

function listed(all: readonly string[]): string {
  const shown = shortened(all);
  return shown.length === 1 ? shown[0]! : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}

/** Ties and contacts need faces that face each other. */
const SHARP = ", or join them in your CAD program if only their edges or corners meet";

function whereLines(lines: BodyPlaces): string {
  const pair = ({ bodies: [one, other], at }: BodyPlaces[number]) => `${one.length + other.length === 2 ? bodyNames([...one, ...other]) : `${bodyNames(one)} and ${bodyNames(other)}`} at ${placeText(at)}`;
  return lines.length > 1
    ? `Some bodies touch only along a line or at a point: ${listed(lines.map(pair))}.`
    : `${capitalize(bodyNames(lines[0]!.bodies.flat()))} touch only along a line or at a point, at ${placeText(lines[0]!.at)}.`;
}

/** What the mesh step says of bodies that only touch along a line or at a point, and hold together elsewhere. */
export function bodyLinesNote(lines: BodyPlaces): string {
  return `${whereLines(lines)} They are not connected there, and no load passes. If it should, add a tie or a contact between them under Connections${SHARP}.`;
}

/** Why there is no mesh for a study without connections whose bodies do not hold together. */
export function separatePiecesText(pieces: ReadonlyArray<readonly number[]>, lines: BodyPlaces = []): string {
  const touching = lines.length ? `${whereLines(lines)} They are not connected there, and no load passes. ` : "";
  return `${touching}The mesh has ${pieces.length} separate pieces: ${shortened(pieces.map(bodyNames)).join("; ")}. A load on one does not reach the others. Join them with ties or contacts under Connections${lines.length ? SHARP : ""}.`;
}

/** What it says where bodies were joined because they overlap. */
export function joinedBodiesNote(joined: BodyPlaces): string {
  const places = joined.map(({ bodies, at }) => `${bodyNames(bodies.flat())} at ${placeText(at)}`);
  return `${places.length === 1 ? `${capitalize(bodyNames(joined[0]!.bodies.flat()))} overlap at ${placeText(joined[0]!.at)}. They were` : `Some bodies overlap: ${listed(places)}. Those were`} joined into one body for the mesh. Check that this is the shape you want.`;
}
