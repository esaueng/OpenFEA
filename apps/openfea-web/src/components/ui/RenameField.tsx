import { useId, useState } from "react";

/** A name that is typed where it stands. Enter or leaving it stores it, Escape keeps the old one. */
export function RenameField({ label, name, onRename, onDone }: {
  label: string;
  name: string;
  /** Returns why the name was refused, or null. */
  onRename: (name: string) => string | null;
  onDone: () => void;
}) {
  const errorId = useId();
  const [draft, setDraft] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const commit = () => {
    const refused = draft.trim() === name ? null : onRename(draft);
    if (refused) setError(refused);
    else onDone();
  };
  return (
    <span className="rename-field">
      <input
        aria-label={label}
        aria-invalid={error !== null}
        aria-describedby={error ? errorId : undefined}
        value={draft}
        autoFocus
        onFocus={(event) => event.currentTarget.select()}
        onClick={(event) => event.stopPropagation()}
        onChange={(event) => { setDraft(event.currentTarget.value); setError(null); }}
        onBlur={() => { if (!error) commit(); else onDone(); }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Enter") commit();
          if (event.key === "Escape") onDone();
        }}
      />
      {error ? <small className="field-error" id={errorId} role="alert">{error}</small> : null}
    </span>
  );
}
