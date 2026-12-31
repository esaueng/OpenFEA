/* Fields of what the study holds: the text stays in the field while the cursor is in it, and is stored when the field is left. */
import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import { parseQuantity, type UnitKind } from "@openfea/units";
import type { UnitSystem } from "../../unitDisplay";
import { QuantityBox, quantityText } from "./QuantityField";
import { useOpenEdit } from "./useOpenEdit";
import { useStoreAfterPress } from "./useStoreAfterPress";

/** What the typed text comes to: something to store, or why it cannot be stored. Null when it is what the study has. */
export type Typed = { store: () => void } | { problem: string; at?: number } | null;

/**
 * The text of one or more boxes that are stored together. `stored` stands for
 * what the study has: once that changes, by undo or by another field on the same
 * value, the text is dropped. With `keepsText` it stays, for a value that changes
 * without a press of the user's. Spread `group` around the boxes.
 */
export function useStoredText({ name, stored, shown, read, keepsText = false }: { name: string; stored: unknown; shown: readonly string[]; read: (texts: readonly string[]) => Typed; keepsText?: boolean }) {
  const group = useRef<HTMLDivElement>(null);
  const [typed, setTyped] = useState<{ texts: readonly string[]; over: string; left: boolean } | null>(null);
  const over = JSON.stringify(stored) ?? "";
  if (typed && typed.over !== over && keepsText) setTyped({ ...typed, over });
  const current = typed && (keepsText || typed.over === over) ? typed : null;
  const reading = current && read(current.texts);
  const refused = reading && "problem" in reading ? reading : null;
  const problem = refused?.problem ?? null;

  function leave(): void {
    if (current && problem) return setTyped({ ...current, left: true });
    setTyped(null);
    if (reading && "store" in reading) reading.store();
  }

  useOpenEdit(reading ? {
    commit: leave,
    problem: problem && `${name}: ${problem}`,
    showProblem() {
      leave();
      group.current?.querySelectorAll("input")[refused?.at ?? 0]?.focus();
    }
  } : null);

  const leaveAfterPress = useStoreAfterPress(leave);

  return {
    texts: current?.texts ?? shown,
    typed: current !== null,
    /** Said once the field was left, and then until it is put right. */
    problem: current?.left ? problem : null,
    /** The box that is at fault, where one alone is. */
    problemAt: refused?.at,
    setText(index: number, text: string): void {
      const texts = (current?.texts ?? shown).map((other, position) => (position === index ? text : other));
      // Typed back to what is stored, it is not typed any more.
      setTyped(texts.join("\n") === shown.join("\n") ? null : { over, left: current?.left ?? false, texts });
    },
    group: {
      ref: group,
      // Without typed text of its own a field leaves undo and redo to the project.
      "data-stored": current ? undefined : "",
      onBlur(event: FocusEvent) {
        if (!event.currentTarget.contains(event.relatedTarget)) leaveAfterPress();
      },
      onKeyDown(event: KeyboardEvent) {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter" && !event.ctrlKey && !event.metaKey) {
          event.preventDefault();
          leave();
        } else if (event.key === "Escape" && current) {
          // The text alone: the form around the field stays open.
          event.stopPropagation();
          setTyped(null);
        }
      }
    }
  };
}

/** What to type, for text without a number in it. */
export function askFor(name: string, example: string): string {
  const what = name.toLowerCase();
  return `Type ${/^[aeiou]/.test(what) ? "an" : "a"} ${what}, such as ${example}.`;
}

/** Changes a number with the arrow keys: it follows while a key is held, and is stored when the key is let go. */
export interface NumberSteps {
  onStep: (steps: number, fine: boolean) => void;
  onEnd: (keep: boolean) => void;
}

const STEPS_OF_KEY: Partial<Record<string, number>> = { ArrowUp: 1, ArrowDown: -1, PageUp: 10, PageDown: -10 };

function useNumberKeys(steps: NumberSteps | undefined, isTyped: boolean) {
  const held = useRef<NumberSteps | null>(null);
  function end(keep: boolean): boolean {
    const wasHeld = held.current;
    held.current = null;
    wasHeld?.onEnd(keep);
    return wasHeld !== null;
  }
  // A field that goes away stores nothing.
  useEffect(() => () => {
    held.current?.onEnd(false);
    held.current = null;
  }, []);
  return {
    /** Whether the key was for this. */
    pressed(event: KeyboardEvent): boolean {
      if (event.key === "Escape" && end(false)) {
        event.stopPropagation();
        return true;
      }
      const count = STEPS_OF_KEY[event.key];
      if (!steps || !count || isTyped || event.ctrlKey || event.metaKey || event.altKey) return false;
      event.preventDefault();
      held.current = steps;
      steps.onStep(count, event.shiftKey);
      return true;
    },
    released(event: KeyboardEvent): void {
      if (event.key in STEPS_OF_KEY) end(true);
    },
    left: () => void end(true)
  };
}

/** One number with its unit. It takes other units too, such as "5 kN" or "2 in". */
export function StoredQuantityField({ name, label = name, what = name, kind, value, unitSystem, example, placeholder = example, plain = (text) => text, optional = false, keepsText, check, steps, onStore, onTyped, takesCursor = false, onCursorTaken, ...box }: {
  /** Names the field in messages, and on screen where no `label` does. */
  name: string;
  label?: ReactNode;
  /** What to type, where the name does not say it. */
  what?: string;
  className?: string;
  "aria-label"?: string;
  disabled?: boolean;
  kind: UnitKind;
  /** Undefined while there is none. */
  value: number | undefined;
  unitSystem: UnitSystem;
  example: string;
  placeholder?: string;
  /** Turns another way to write the number into one that can be read, such as "150 %" into "1.5". */
  plain?: (text: string) => string;
  /** An emptied field stores that there is no value. */
  optional?: boolean;
  /** What is typed outlives another stored value. */
  keepsText?: boolean;
  /** Why a number that can be read cannot be stored, or null. */
  check?: (stored: number) => string | null;
  /** Lets the arrow keys change it. */
  steps?: NumberSteps;
  onStore: (stored: number | undefined) => void;
  /** What the text comes to while it is typed: undefined for an empty field, NaN when it cannot be read, and null once it is stored or given up. */
  onTyped?: (stored: number | undefined | null) => void;
  /** Puts the cursor here once. */
  takesCursor?: boolean;
  onCursorTaken?: () => void;
}) {
  const shown = quantityText(value, kind, unitSystem);
  const parse = (text: string) => parseQuantity(plain(text), kind, unitSystem);
  const field = useStoredText({
    name,
    stored: value,
    shown: [shown],
    keepsText,
    read([text = ""]) {
      const parsed = parse(text);
      if (!parsed.ok) {
        if (!parsed.empty) return { problem: /\d/.test(text) ? parsed.error : askFor(what, example) };
        if (value === undefined) return null;
        return optional ? { store: () => onStore(undefined) } : { problem: askFor(what, example) };
      }
      // The same number in other digits or units is no change.
      if (quantityText(parsed.stored, kind, unitSystem) === shown) return null;
      const problem = check?.(parsed.stored);
      return problem ? { problem } : { store: () => onStore(parsed.stored) };
    }
  });
  const keys = useNumberKeys(steps, field.typed);
  const [text = ""] = field.texts;
  const parsed = field.typed ? parse(text) : null;
  const typedValue = parsed && (parsed.ok ? parsed.stored : parsed.empty ? undefined : Number.NaN);
  const reported = useRef<number | undefined | null>(null);
  useEffect(() => {
    if (Object.is(reported.current, typedValue)) return;
    reported.current = typedValue;
    onTyped?.(typedValue);
  });
  const reportTo = useRef(onTyped);
  useEffect(() => { reportTo.current = onTyped; });
  // A field that goes away takes its text with it.
  useEffect(() => () => reportTo.current?.(null), []);
  useEffect(() => {
    if (!takesCursor) return;
    const input = field.group.ref.current?.querySelector("input");
    const section = input?.closest("details");
    if (section) section.open = true;
    input?.focus();
    input?.select();
    onCursorTaken?.();
  });
  return (
    <div
      className="stored-field"
      {...field.group}
      onKeyDown={(event) => { if (!keys.pressed(event)) field.group.onKeyDown(event); }}
      onKeyUp={keys.released}
      onBlur={(event) => {
        keys.left();
        field.group.onBlur(event);
      }}
    >
      <QuantityBox {...box} label={label} text={text} kind={kind} unitSystem={unitSystem} placeholder={placeholder} error={field.problem} onText={(next) => field.setText(0, next)} />
    </div>
  );
}

/** X, Y and Z, stored together once all three were left. */
export function StoredVectorField({ name, kind, value, round = (component) => component, unitSystem, problemOf, onStore }: {
  name: string;
  kind: UnitKind;
  value: readonly [number, number, number];
  /** How exact a component is shown. */
  round?: (component: number) => number;
  unitSystem: UnitSystem;
  /** Why three numbers that can be read cannot be stored, or null. */
  problemOf?: (value: [number, number, number]) => string | null;
  onStore: (value: [number, number, number]) => void;
}) {
  const shown = value.map((component) => quantityText(round(component), kind, unitSystem));
  const field = useStoredText({
    name,
    stored: value,
    shown,
    read(texts) {
      const parsed = texts.map((text) => parseQuantity(text, kind, unitSystem));
      const at = parsed.findIndex(({ ok }) => !ok);
      const wrong = parsed[at];
      if (wrong && !wrong.ok) return { at, problem: wrong.empty ? "Type X, Y and Z." : wrong.error };
      const numbers = parsed.map((item) => (item.ok ? item.stored : 0)) as [number, number, number];
      const nextTexts = numbers.map((component) => quantityText(component, kind, unitSystem));
      if (nextTexts.join() === shown.join()) return null;
      // A component that was not typed keeps its exact value.
      const next = numbers.map((component, index) => (nextTexts[index] === shown[index] ? value[index]! : component)) as [number, number, number];
      const problem = problemOf?.(next);
      return problem ? { problem } : { store: () => onStore(next) };
    }
  });
  return (
    <div className="probe-fields" role="group" aria-label={name} {...field.group}>
      {(["X", "Y", "Z"] as const).map((axis, index) => (
        <QuantityBox key={axis} label={axis} text={field.texts[index]!} kind={kind} unitSystem={unitSystem} error={Boolean(field.problem) && (field.problemAt ?? index) === index} onText={(text) => field.setText(index, text)} />
      ))}
      {field.problem && <p className="field-error" role="alert">{field.problem}</p>}
    </div>
  );
}
