/**
 * Splits the large immutable pieces of a project (CAD files, solver meshes)
 * out of its record. They are written once and then referenced, so an autosave
 * after a small edit writes a few kilobytes instead of the whole model, and
 * the undo history does not repeat them.
 */

/** Object keys that hold such a piece. */
const PART_KEYS: ReadonlySet<string> = new Set(["embeddedModel", "nativeCad", "visualMesh", "coreCloudGeometry", "actualCoreModel", "coreModel", "volumeMesh"]);
const REFERENCE_KEY = "$part";

type PartReference = { [REFERENCE_KEY]: string };
type Reduced = { value: unknown; parts: ReadonlySet<object> };

const NO_PARTS: ReadonlySet<object> = new Set();

export interface SplitRecord {
  /** The record with a reference in place of each part. */
  setup: unknown;
  parts: ReadonlyMap<string, object>;
}

/** Remembers parts by identity, which works because project data is never changed in place. */
export class PartRegistry {
  private readonly ids = new WeakMap<object, string>();
  private readonly reduced = new WeakMap<object, Reduced>();

  split(record: object): SplitRecord {
    const { value, parts } = this.reduce(record);
    return { setup: value, parts: new Map([...parts].map((part) => [this.idOf(part), part])) };
  }

  /** The record with its parts put back, or null when one is missing. */
  join(setup: unknown, parts: ReadonlyMap<string, unknown>): unknown {
    const joined = new Map<object, unknown>();
    let complete = true;
    const restore = (value: unknown): unknown => {
      if (typeof value !== "object" || value === null || ArrayBuffer.isView(value)) return value;
      if (joined.has(value)) return joined.get(value);
      let result: unknown;
      if (isReference(value)) {
        const part = parts.get(value[REFERENCE_KEY]);
        if (typeof part === "object" && part !== null) this.ids.set(part, value[REFERENCE_KEY]);
        else complete = false;
        result = part;
      } else if (Array.isArray(value)) {
        const items = value.map(restore);
        result = items.some((item, index) => item !== value[index]) ? items : value;
      } else {
        const entries = Object.entries(value).map(([key, item]) => [key, restore(item)] as const);
        result = entries.some(([key, item]) => item !== (value as Record<string, unknown>)[key]) ? Object.fromEntries(entries) : value;
      }
      joined.set(value, result);
      return result;
    };
    const record = restore(setup);
    return complete ? record : null;
  }

  private idOf(part: object): string {
    let id = this.ids.get(part);
    if (!id) {
      id = crypto.randomUUID();
      this.ids.set(part, id);
    }
    return id;
  }

  private reduce(value: object): Reduced {
    const known = this.reduced.get(value);
    if (known) return known;
    const parts = new Set<object>();
    let changed = false;
    const visit = (key: string, item: unknown): unknown => {
      if (typeof item !== "object" || item === null || ArrayBuffer.isView(item)) return item;
      if (PART_KEYS.has(key)) {
        parts.add(item);
        changed = true;
        return { [REFERENCE_KEY]: this.idOf(item) } satisfies PartReference;
      }
      const inner = this.reduce(item);
      for (const part of inner.parts) parts.add(part);
      if (inner.value !== item) changed = true;
      return inner.value;
    };
    const copy: unknown = Array.isArray(value)
      ? value.map((item) => visit("", item))
      : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(key, item)]));
    const result: Reduced = changed ? { value: copy, parts } : { value, parts: NO_PARTS };
    this.reduced.set(value, result);
    return result;
  }
}

function isReference(value: object): value is PartReference {
  return REFERENCE_KEY in value && typeof value[REFERENCE_KEY] === "string";
}
