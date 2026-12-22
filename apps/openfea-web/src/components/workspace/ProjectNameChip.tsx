import { useState } from "react";

/** The project name in the top bar; click it to rename. */
export function ProjectNameChip({ name, onRename }: { name: string; onRename: (name: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);

  if (draft === null) {
    return (
      <button className="breadcrumb-chip breadcrumb-button" type="button" onClick={() => setDraft(name)} title="Rename project">
        {name}
      </button>
    );
  }

  const commit = () => {
    setDraft(null);
    if (draft.trim()) onRename(draft);
  };
  return (
    <>
      <span className="visually-hidden" id="project-name-hint">Press Enter to save, Escape to cancel.</span>
      <input
        className="breadcrumb-chip breadcrumb-input"
        // The bar gives this field its meaning visually; without a name it reads
        // as an unlabelled textbox to assistive technology.
        aria-label="Project name"
        aria-describedby="project-name-hint"
        value={draft}
        autoFocus
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
          if (event.key === "Escape") setDraft(null);
        }}
      />
    </>
  );
}
