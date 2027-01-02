// What the user reads when our reader or mesher gave no answer. Its own words
// name the place, and the code says what can be done about it.
import type { CadRefusalCode } from "@openfea/cad";
import { placeText } from "./bodyNames";
import { capitalize } from "./textCase";

const EXPORT_AGAIN = "Export the part again from your CAD program as a solid body, and upload it.";

/** Each takes the words of the refusal. */
const NO_MESH: Record<CadRefusalCode, (why: string) => string> = {
  "no-solids": () => `The file holds no solid body, so there is nothing to mesh. ${EXPORT_AGAIN}`,
  "not-solid": (why) => `The part is not a closed solid body: ${why}. ${EXPORT_AGAIN}`,
  "not-closed": (why) => `The part is not a closed solid body: ${why}. ${EXPORT_AGAIN}`,
  // The check of an upload offers the repair. A project from before it has the part as it came.
  "inside-out": () => "The faces of this part point inwards, as if it were turned inside out. Upload it again, and use Close the gaps.",
  "mixed-sides": () => `The faces of this part do not agree on which side it is solid: some point inwards and others outwards. ${EXPORT_AGAIN}`,
  unreadable: (why) => `The mesher cannot read this STEP file: ${why}. ${EXPORT_AGAIN}`,
  damaged: (why) => `The mesher cannot read this STEP file: ${why}. ${EXPORT_AGAIN}`,
  unmeasurable: (why) => `The mesher cannot follow the shape of this part: ${why}. ${EXPORT_AGAIN}`,
  untriangulated: (why) => `The mesher cannot follow the shape of this part: ${why}. ${EXPORT_AGAIN}`,
  "too-large": (why) => `The part needs a larger mesh than can be made here: ${why}. Use a coarser mesh, or take small details off the part.`,
  unsupported: (why) => `This part cannot be meshed here: ${why}.`,
  "no-joining": (why) => `This part cannot be meshed here: ${why}.`,
  overlap: (why) => `${capitalize(whereTheyOverlap(why))}, and they cannot be joined here. Join them or remove the overlap in your CAD program, and upload the part again.`,
  materials: (why) => `${capitalize(why)}. Give them the same material, or remove the overlap in your CAD program.`,
  unmeshed: (why) => `The part could not be meshed: ${why}. Try a finer or a coarser mesh, or take small details off the part.`,
  stopped: () => "The mesher broke down on this part. Try a finer or a coarser mesh."
};

/** Without what the kernel says of it. */
const whereTheyOverlap = (why: string) => why.split(" and can not be joined: ")[0]!
  .replace(/\(([^()]+)\)$/, (_, at: string) => placeText(at.split(", ").map(Number)));

/** Ends a sentence that starts with "because". */
const UNCHECKED: Partial<Record<string, string>> = {
  unsupported: "the file holds something that the check does not know",
  unreadable: "the check could not read all of the file",
  damaged: "the check could not read all of the file",
  "inside-out": "its faces point inwards",
  "mixed-sides": "on which side of its faces it is solid could not be told",
  untriangulated: "the shape of a face could not be followed",
  unmeasurable: "the size of a body could not be told",
  "too-large": "the part has too many details for the check",
  timeout: "the check took too long"
};

/** The refusal in `error`, or null when something else went wrong, which has words of its own. */
function refusalIn(error: unknown): { code: CadRefusalCode; why: string } | null {
  const { name, code, message } = Object(error) as { name?: unknown; code?: unknown; message?: unknown };
  if (name === "RuntimeError") return { code: "stopped", why: "" };
  if (name !== "CadRefusal" || !Object.hasOwn(NO_MESH, String(code))) return null;
  return { code: code as CadRefusalCode, why: readable(String(message)).slice(0, 600) };
}

/** Places and lengths come with all their digits. */
const readable = (words: string) => words.replace(/^parse error: /, "").replace(/\.$/, "")
  .replace(/-?\d+\.\d{3,}(?:e[+-]?\d+)?/g, (number) => String(Math.abs(Number(number)) < 0.01 ? Number(Number(number).toPrecision(2)) : Number(Number(number).toFixed(2))));

/** No mesh has few enough nodes. A coarser one may. */
export const isTooLarge = (error: unknown) => refusalIn(error)?.code === "too-large";

/** The same error, in words for somebody who waits for a mesh. */
export function meshFailure(error: unknown): unknown {
  const refusal = refusalIn(error);
  return refusal ? Object.assign(new Error(NO_MESH[refusal.code](refusal.why), { cause: error }), { name: "CadRefusal", code: refusal.code }) : error;
}

/** Why it is not known whether a part is a closed solid. Nothing here says that the file is bad. */
export function uncheckedBecause(error: unknown): string {
  const { code } = Object(error) as { code?: unknown };
  return `Whether this part is a closed solid is not known, because ${UNCHECKED[String(code)] ?? "the check stopped"}.`;
}

/** The same error, in words for somebody who wants the gaps closed. */
export function repairFailure(error: unknown): unknown {
  const refusal = refusalIn(error);
  return refusal ? Object.assign(new Error("The gaps could not be closed here. Close them in your CAD program and upload the part again.", { cause: error }), { name: "CadRefusal", code: refusal.code }) : error;
}

/** The same error, in words for somebody who wants to see the part. */
export function previewFailure(error: unknown): unknown {
  const refusal = refusalIn(error);
  return refusal ? Object.assign(new Error(`The shape in this STEP file cannot be read here. ${EXPORT_AGAIN}`, { cause: error }), { name: "CadRefusal", code: refusal.code }) : error;
}
