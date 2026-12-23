import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Search } from "lucide-react";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { searchCommands, workspaceCommands, type WorkspaceCommand } from "../../state/commands";
import { useWorkspace } from "../../state/workspace";
import "../../styles/command-palette.css";

/** Finds and runs any action by name. */
export function CommandPalette({ onClose }: { onClose: () => void }) {
  const workspace = useWorkspace();
  const dialogRef = useFocusTrap<HTMLDivElement>(true, onClose);
  const listRef = useRef<HTMLUListElement>(null);
  // Listed once: what can be done must not change under the cursor while choosing.
  const [commands] = useState(() => workspaceCommands(workspace, workspace.store.getState()));
  const { singleKeyShortcuts } = workspace.store.getState().preferences;
  const [query, setQuery] = useState("");
  const matches = useMemo(() => searchCommands(commands, query), [commands, query]);
  const [index, setIndex] = useState(0);
  const active = matches[index];

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function choose(command: WorkspaceCommand | undefined): void {
    if (!command || command.unavailable) return;
    // Closed first: a command may open a dialog of its own.
    onClose();
    command.run();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "Enter") {
      event.preventDefault();
      return choose(active);
    }
    const target = { ArrowDown: index + 1, ArrowUp: index - 1 }[event.key];
    if (target === undefined || !matches.length) return;
    event.preventDefault();
    setIndex((target + matches.length) % matches.length);
  }

  return (
    <div className="command-palette-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={dialogRef} className="command-palette" role="dialog" aria-modal="true" aria-label="Search commands">
        <div className="command-palette-search">
          <Search size={17} aria-hidden="true" />
          <input
            type="text"
            role="combobox"
            aria-label="Search commands"
            aria-expanded="true"
            aria-controls="command-palette-list"
            aria-activedescendant={active ? optionId(active) : undefined}
            aria-autocomplete="list"
            placeholder="What do you want to do?"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => { setQuery(event.currentTarget.value); setIndex(0); }}
            onKeyDown={handleKeyDown}
          />
        </div>
        <ul ref={listRef} className="command-palette-list" id="command-palette-list" role="listbox" aria-label="Commands">
          {matches.map((command, position) => (
            <li
              key={command.id}
              id={optionId(command)}
              role="option"
              aria-selected={position === index}
              aria-disabled={command.unavailable ? true : undefined}
              onMouseMove={() => setIndex(position)}
              onClick={() => choose(command)}
            >
              <span className="command-palette-label">
                {command.label}
                {command.unavailable ? <small>{command.unavailable}.</small> : null}
              </span>
              {command.shortcut && (singleKeyShortcuts || command.shortcut.length > 1) ? <kbd>{command.shortcut}</kbd> : <span className="command-palette-group">{command.group}</span>}
            </li>
          ))}
        </ul>
        {matches.length ? null : <p className="command-palette-empty" role="status">No command matches “{query}”.</p>}
      </div>
    </div>
  );
}

function optionId(command: WorkspaceCommand): string {
  return `command-${command.id}`;
}
