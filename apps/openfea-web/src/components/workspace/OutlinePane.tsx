import { useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent } from "react";
import { AlertTriangle, Anchor, ArrowDownToLine, Box, ChartColumn, Check, ChevronDown, ChevronRight, Circle, Clock, Contrast, Ellipsis, EqualApproximately, Grid3x3, Layers3, Link2, LoaderCircle, Plus, SlidersHorizontal, Target, X, type LucideIcon } from "lucide-react";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { isDestructive, openRow, rowCommands, type WorkspaceCommand } from "../../state/commands";
import type { OutlineRow, OutlineStatus } from "../../state/outline";
import { useWorkspace, useWorkspaceState, type Workspace } from "../../state/workspace";
import type { WorkspaceState } from "../../state/workspaceState";
import type { StepId } from "../../state/steps";
import { PopupMenu } from "../ui/PopupMenu";

const SECTION_ICONS: Record<StepId, LucideIcon> = {
  model: Box,
  material: Layers3,
  supports: Anchor,
  loads: ArrowDownToLine,
  connections: Link2,
  mesh: Grid3x3,
  run: SlidersHorizontal,
  goal: Target,
  results: ChartColumn
};

const STATUS_ICONS: Record<OutlineStatus, { icon: LucideIcon; words: string } | null> = {
  done: { icon: Check, words: "complete" },
  todo: { icon: Circle, words: "to do" },
  problem: { icon: AlertTriangle, words: "needs attention" },
  probable: { icon: EqualApproximately, words: "probably met" },
  missed: { icon: X, words: "missed" },
  undecided: { icon: Contrast, words: "undecided" },
  outdated: { icon: Clock, words: "outdated" },
  busy: { icon: LoaderCircle, words: "in progress" },
  current: null,
  none: null
};

/** The outline over the viewer, where there is no room to dock it. */
export function OutlineDrawer() {
  const { openPopover } = useWorkspace();
  const close = () => openPopover(null);
  const drawerRef = useFocusTrap<HTMLDivElement>(true, close);
  return (
    <>
      <div className="shortcut-popover-backdrop" aria-hidden="true" onMouseDown={close} />
      <div ref={drawerRef} className="outline-drawer" id="workspace-outline" role="dialog" aria-modal="true" aria-label="Project outline">
        <OutlinePane onNavigate={close} />
      </div>
    </>
  );
}

/** The project as a tree. It is how every part of a study is found, opened, renamed and removed. */
export function OutlinePane({ onNavigate }: { onNavigate?: () => void }) {
  const workspace = useWorkspace();
  const { select, openPopover } = workspace;
  const rows = useWorkspaceState(select.outline);
  const selectedId = useWorkspaceState(selectedRowId);
  const treeRef = useRef<HTMLDivElement>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ row: OutlineRow; at: { x: number; y: number }; anchor: Element } | null>(null);

  // One row is in the tab order: the last one focused, or else the selected one.
  const tabStop = [focusedId, selectedId].find((id) => rows.some((row) => row.id === id)) ?? rows[0]?.id;

  function open(row: OutlineRow): void {
    openRow(workspace, row);
    onNavigate?.();
  }

  function focusRow(row: OutlineRow | undefined): void {
    if (row) treeRef.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(row.id)}"]`)?.focus();
  }

  function openMenu(row: OutlineRow, anchor: Element, at?: { x: number; y: number }): void {
    if (!commandsFor(row).length) return;
    const { left, bottom } = anchor.getBoundingClientRect();
    setMenu({ row, anchor, at: at ?? { x: left + 16, y: bottom } });
  }

  function commandsFor(row: OutlineRow): WorkspaceCommand[] {
    return rowCommands(workspace, workspace.store.getState(), row, (studyId) => setRenamingId(`study:${studyId}`));
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>, row: OutlineRow): void {
    // Keys typed in the rename field belong to it.
    if (event.target !== event.currentTarget) return;
    const index = rows.indexOf(row);
    const act = keyAction(event, { row, rows, index, open, focusRow, openMenu: () => openMenu(row, event.currentTarget), command: (verb) => commandsFor(row).find((item) => item.id.startsWith(`${verb}:`))?.run });
    if (!act) return;
    event.preventDefault();
    act();
  }

  return (
    <div className="outline">
      <div className="outline-header">
        <h2>Outline</h2>
        <button className="text-button" type="button" onClick={() => openPopover("newStudy")}>
          <Plus size={14} aria-hidden="true" />New study
        </button>
        {onNavigate ? (
          <button className="icon-button" type="button" aria-label="Close outline" onClick={onNavigate}><X size={16} aria-hidden="true" /></button>
        ) : null}
      </div>
      <div ref={treeRef} className="outline-tree" role="tree" aria-label="Project outline">
        {rows.map((row) => (
          <Row
            key={row.id}
            row={row}
            selected={row.id === selectedId}
            tabStop={row.id === tabStop}
            renaming={row.id === renamingId}
            onOpen={() => open(row)}
            onFocus={(event) => { if (event.target === event.currentTarget) setFocusedId(row.id); }}
            onKeyDown={(event) => handleKeyDown(event, row)}
            onMenu={(anchor, at) => openMenu(row, anchor, at)}
            onRenamed={() => { setRenamingId(null); requestAnimationFrame(() => focusRow(row)); }}
          />
        ))}
      </div>
      {menu ? (
        <PopupMenu
          label={`Actions for ${menu.row.label}`}
          items={commandsFor(menu.row).map((command) => ({ ...command, destructive: isDestructive(command) }))}
          at={menu.at}
          anchor={menu.anchor}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </div>
  );
}

/** The row for what the inspector shows. */
function selectedRowId({ navigation }: WorkspaceState): string {
  if (navigation.activeStep === "model") return "geometry";
  return navigation.openEntry ? `${navigation.openEntry.kind}:${navigation.openEntry.id}` : `step:${navigation.activeStep}`;
}

interface KeyContext {
  row: OutlineRow;
  rows: readonly OutlineRow[];
  index: number;
  open: (row: OutlineRow) => void;
  focusRow: (row: OutlineRow | undefined) => void;
  openMenu: () => void;
  command: (verb: string) => (() => void) | undefined;
}

/** The keys of the ARIA tree pattern, then F2 and Delete as in a file list. */
function keyAction(event: KeyboardEvent, { row, rows, index, open, focusRow, openMenu, command }: KeyContext): (() => void) | undefined {
  const isStudy = row.target.kind === "study";
  const expanded = isStudy && (rows[index + 1]?.level ?? 1) > row.level;
  switch (event.key) {
    case "ArrowDown": return () => focusRow(rows[index + 1]);
    case "ArrowUp": return () => focusRow(rows[index - 1]);
    case "Home": return () => focusRow(rows[0]);
    case "End": return () => focusRow(rows.at(-1));
    case "ArrowRight":
      if (isStudy && !expanded) return () => open(row);
      return () => { if ((rows[index + 1]?.level ?? 0) > row.level) focusRow(rows[index + 1]); };
    case "ArrowLeft": return () => focusRow(rows.slice(0, index).findLast((candidate) => candidate.level < row.level));
    case "Enter":
    case " ": return () => open(row);
    case "F2": return command("rename");
    case "Delete":
    case "Backspace": {
      const remove = command("remove") ?? command("delete");
      return remove && (() => { focusRow(rows[index - 1]); remove(); });
    }
    case "ContextMenu": return openMenu;
    case "F10": return event.shiftKey ? openMenu : undefined;
    default: return undefined;
  }
}

interface RowProps {
  row: OutlineRow;
  selected: boolean;
  tabStop: boolean;
  renaming: boolean;
  onOpen: () => void;
  onFocus: (event: FocusEvent<HTMLDivElement>) => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onMenu: (anchor: Element, at?: { x: number; y: number }) => void;
  onRenamed: () => void;
}

function Row({ row, selected, tabStop, renaming, onOpen, onFocus, onKeyDown, onMenu, onRenamed }: RowProps) {
  const { target } = row;
  const isStudy = target.kind === "study";
  const expanded = useWorkspaceState((state) => isStudy && state.document.activeStudyId === target.studyId);
  const status = STATUS_ICONS[row.status];
  const Icon = target.kind === "step" ? SECTION_ICONS[target.step] : null;
  const hasMenu = target.kind !== "step" || target.step === "mesh";
  const openMenuAt = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onMenu(event.currentTarget, { x: event.clientX, y: event.clientY });
  };
  return (
    <div
      className={["outline-row", `level-${row.level}`, isStudy && "study", selected && "selected", row.status].filter(Boolean).join(" ")}
      role="treeitem"
      aria-level={row.level}
      aria-selected={selected}
      aria-expanded={isStudy ? expanded : undefined}
      aria-label={rowName(row)}
      aria-haspopup={hasMenu ? "menu" : undefined}
      data-row={row.id}
      data-initial-focus={tabStop || undefined}
      tabIndex={tabStop ? 0 : -1}
      title={row.note ?? row.detail}
      onClick={onOpen}
      onFocus={onFocus}
      onKeyDown={onKeyDown}
      onContextMenu={hasMenu ? openMenuAt : undefined}
    >
      {isStudy ? (expanded ? <ChevronDown className="outline-row-icon" aria-hidden="true" /> : <ChevronRight className="outline-row-icon" aria-hidden="true" />) : null}
      {Icon ? <Icon className="outline-row-icon" aria-hidden="true" /> : null}
      {renaming && isStudy
        ? <RenameField studyId={target.studyId} name={row.label} onDone={onRenamed} />
        : (
          <span className="outline-row-text">
            <span className={target.kind === "load" ? "outline-row-label load-mark" : "outline-row-label"}>{row.label}</span>
            {isStudy ? <small>{[row.detail, row.note].filter(Boolean).join(" · ")}</small> : row.detail ? <span className="outline-row-detail">{row.detail}</span> : null}
          </span>
        )}
      {hasMenu ? (
        <button className="outline-row-menu" type="button" tabIndex={-1} aria-hidden="true" title="Actions" onClick={(event) => { event.stopPropagation(); onMenu(event.currentTarget); }}>
          <Ellipsis size={15} />
        </button>
      ) : null}
      {status ? <status.icon className="outline-row-status" aria-hidden="true" /> : null}
    </div>
  );
}

function rowName({ label, detail, status, note }: OutlineRow): string {
  return [label, detail, note ?? STATUS_ICONS[status]?.words].filter(Boolean).join(", ");
}

function RenameField({ studyId, name, onDone }: { studyId: string; name: string; onDone: () => void }) {
  const { documents } = useWorkspace();
  const [draft, setDraft] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const commit = () => {
    const refused = draft.trim() === name ? null : documents.renameStudy(studyId, draft);
    if (refused) setError(refused);
    else onDone();
  };
  return (
    <span className="outline-rename">
      <input
        aria-label="Study name"
        aria-invalid={error !== null}
        aria-describedby={error ? "outline-rename-error" : undefined}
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
      {error ? <small className="field-error" id="outline-rename-error" role="alert">{error}</small> : null}
    </span>
  );
}

/** Where the user is, in words: "Static stress · Loads". */
export function currentPlace({ select }: Workspace): (state: WorkspaceState) => string {
  return (state) => {
    const study = select.study(state);
    const step = select.outline(state).find((row) => row.target.kind === "step" && row.target.step === state.navigation.activeStep);
    return [study?.name, step?.label].filter(Boolean).join(" · ");
  };
}
