import type { Mesh } from "./api";

/**
 * Tells a mesh that was damaged on the way, such as in a store, from the one
 * that was made. It is no protection against someone who wants to deceive.
 * Two hashes of 32 bits over the arrays and the other fields as text. Each step
 * keeps all states apart, so one changed word always shows.
 */
export function checksumOf({ format, engine, nodesMm, elements, triangles, triangleFaces, faceCount, minSicn, coarsened, stretched, straightEdges, faceSizes, warnings }: Omit<Mesh, "checksum">): string {
  const rest = JSON.stringify({ format, engine, faceCount, minSicn, coarsened, stretched, straightEdges, faceSizes, warnings }, plain);
  let [first, second] = [0x811c9dc5, 0x9e3779b9];
  const add = (word: number) => {
    first = Math.imul(first ^ word, 0x01000193);
    first ^= first >>> 15;
    second = Math.imul(second ^ word, 0x85ebca6b);
    second ^= second >>> 13;
  };
  // JSON writes a minus zero as 0, which is the same number with other bits.
  for (const list of [Uint32Array.from(rest, (letter) => letter.codePointAt(0)!), nodesMm.map((value) => value + 0), elements, triangles, triangleFaces]) {
    const words = new Uint32Array(list.buffer, list.byteOffset, list.byteLength / 4);
    // The length too, so that nothing can move from the end of one list to the start of the next.
    add(words.length);
    for (let at = 0; at < words.length; at += 1) add(words[at]!);
  }
  return [first, second].map((half) => (half >>> 0).toString(16).padStart(8, "0")).join("");
}

/** The same text for the same content: a store can change the order of fields, and JSON has no word for NaN. */
function plain(_: string, value: unknown): unknown {
  if (typeof value === "number" && !Number.isFinite(value)) return String(value);
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).sort(([left], [right]) => (left < right ? -1 : 1)));
}
