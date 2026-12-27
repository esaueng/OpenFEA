import { useRef } from "react";
import { ChevronDown, FilePlus2, FlaskConical, FolderOpen, HardDrive, Keyboard, Moon, RotateCcw, Save, Sun, X } from "lucide-react";
import type { CloudBackupPreference } from "../cloudBackup";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { useProjectLibrary } from "../hooks/useProjectLibrary";
import type { LibraryEntry } from "../lib/projectLibrary";
import type { ProjectShelf } from "../lib/projectShelf";
import { BUILDER_URL, COUNTING_URL, FEEDBACK_URL, GITHUB_URL, GUIDE_URL } from "../links";
import { PROJECT_FILE_ACCEPT } from "../openableFiles";
import { handleRadioGroupKeyDown, radioTabIndex } from "./radioGroupKeyboard";
import { StepReaderRow } from "./StepReaderRow";
import { KofiLink } from "./KofiLink";
import type { UnitSystem } from "../unitDisplay";
import type { ThemeMode } from "../workspaceViewTypes";

interface ProjectMenuProps {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  name: string;
  onRename: (name: string) => void;
  /** What can be made again; undefined when nothing can. */
  redoLabel: string | undefined;
  onRedo: () => void;
  library: ProjectShelf;
  /** The open project, which Recent leaves out. */
  openProjectId: string | null;
  onNewProject: () => void;
  onOpenProjectFile: (file: File) => void;
  onOpenStored: (id: string) => void;
  onSaveToFile: () => void;
  storagePreference: CloudBackupPreference | null;
  /** The project no longer fits in this browser, and nobody has said what to do then. */
  storageNeeded: boolean;
  onOpenStorage: () => void;
  themeMode: ThemeMode;
  unitSystem: UnitSystem;
  onThemeModeChange: (mode: ThemeMode) => void;
  onUnitSystemChange: (unitSystem: UnitSystem) => void;
  onOpenValidationGallery: () => void;
  onOpenShortcutGuide: () => void;
}

const MAX_MENU_RECENTS = 5;
const SAVED_AT = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

const STORAGE_CHOICE = { cloud: "Recovery on", local: "Local only" };

/** The project's name with its menu: rename, new, open, save, storage and recent projects, then theme, units and project links. */
export function ProjectMenu({ open, onToggle, ...menu }: ProjectMenuProps) {
  return (
    <>
      <button className="project-button" type="button" aria-expanded={open} aria-controls="workspace-project-menu" title={menu.name} onClick={onToggle}>
        <span className="project-button-text">
          <span><span className="visually-hidden">Project: </span>{menu.name}</span>
          {menu.storageNeeded ? <small className="storage-needed">Choose storage</small> : null}
        </span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open ? <ProjectMenuPopover {...menu} /> : null}
    </>
  );
}

function ProjectMenuPopover({ onClose, name, onRename, redoLabel, onRedo, library, openProjectId, onNewProject, onOpenProjectFile, onOpenStored, onSaveToFile, storagePreference, storageNeeded, onOpenStorage, themeMode, unitSystem, onThemeModeChange, onUnitSystemChange, onOpenValidationGallery, onOpenShortcutGuide }: Omit<ProjectMenuProps, "open" | "onToggle">) {
  const popoverRef = useFocusTrap<HTMLDivElement>(true, onClose);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recent = useProjectLibrary(library).entries?.filter((entry) => entry.id !== openProjectId).slice(0, MAX_MENU_RECENTS) ?? [];
  const thenClose = (act: () => void) => () => { onClose(); act(); };

  return (
    <>
      {/* The press leaves the name's field, which stores it; the click closes the menu. */}
      <div className="shortcut-popover-backdrop" aria-hidden="true" onClick={onClose} />
      <div ref={popoverRef} className="project-menu-popover" id="workspace-project-menu" role="dialog" aria-modal="true" aria-label="Project">
        <div className="project-menu-header">
          <strong>Project</strong>
          <button className="shortcut-popover-close" type="button" aria-label="Close project menu" onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <label className="project-menu-row">
          <span>Project name</span>
          <input
            defaultValue={name}
            onBlur={({ currentTarget }) => {
              onRename(currentTarget.value);
              if (!currentTarget.value.trim()) currentTarget.value = name;
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              const isEnter = event.key === "Enter";
              // The key also saves the project to a file, with the name as it is typed.
              const isSave = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s";
              if (isEnter || isSave) onRename(event.currentTarget.value);
              if (!isEnter) return;
              // Or the key would also press the button that gets the focus back.
              event.preventDefault();
              onClose();
            }}
          />
        </label>
        <div className="project-menu-commands">
          {redoLabel === undefined ? null : (
            <button className="project-menu-redo" type="button" onClick={thenClose(onRedo)}><RotateCcw className="redo-icon" size={15} aria-hidden="true" /><span>Redo: {redoLabel}</span></button>
          )}
          <button type="button" onClick={thenClose(onNewProject)}><FilePlus2 size={15} aria-hidden="true" />New project</button>
          <button type="button" onClick={() => fileInputRef.current?.click()}><FolderOpen size={15} aria-hidden="true" />Open file</button>
          <button type="button" onClick={thenClose(onSaveToFile)}><Save size={15} aria-hidden="true" />Save to file<kbd>Ctrl/Cmd S</kbd></button>
          <button className="project-menu-storage" type="button" onClick={onOpenStorage}>
            <HardDrive size={15} aria-hidden="true" />Storage
            <small className={storageNeeded ? "storage-needed" : undefined}>{storagePreference ? STORAGE_CHOICE[storagePreference] : "Not chosen"}</small>
          </button>
          <input
            ref={fileInputRef}
            className="visually-hidden"
            type="file"
            aria-label="Open project file"
            tabIndex={-1}
            accept={PROJECT_FILE_ACCEPT}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (file) thenClose(() => onOpenProjectFile(file))();
            }}
          />
        </div>
        {recent.length ? (
          <div className="project-menu-commands project-menu-recent" role="group" aria-labelledby="project-menu-recent">
            <span id="project-menu-recent">Recent</span>
            {recent.map((entry) => (
              <button key={entry.id} type="button" title={projectSummary(entry)} onClick={thenClose(() => onOpenStored(entry.id))}>
                <span>{entry.name}</span>
              </button>
            ))}
          </div>
        ) : null}
        <div className="project-menu-row">
          <span id="project-menu-theme">Theme</span>
          <div className="segmented" role="radiogroup" aria-labelledby="project-menu-theme" onKeyDown={handleRadioGroupKeyDown}>
            <button type="button" role="radio" aria-checked={themeMode === "dark"} tabIndex={radioTabIndex(themeMode === "dark")} className={themeMode === "dark" ? "active" : ""} onClick={() => onThemeModeChange("dark")}>
              <Moon size={14} aria-hidden="true" />Dark
            </button>
            <button type="button" role="radio" aria-checked={themeMode === "light"} tabIndex={radioTabIndex(themeMode === "light")} className={themeMode === "light" ? "active" : ""} onClick={() => onThemeModeChange("light")}>
              <Sun size={14} aria-hidden="true" />Light
            </button>
          </div>
        </div>
        <div className="project-menu-row">
          <span id="project-menu-units">Units</span>
          <div className="segmented" role="radiogroup" aria-labelledby="project-menu-units" onKeyDown={handleRadioGroupKeyDown}>
            <button type="button" role="radio" aria-checked={unitSystem === "SI"} tabIndex={radioTabIndex(unitSystem === "SI")} className={unitSystem === "SI" ? "active" : ""} onClick={() => onUnitSystemChange("SI")}>
              Metric (mm)
            </button>
            <button type="button" role="radio" aria-checked={unitSystem === "US"} tabIndex={radioTabIndex(unitSystem === "US")} className={unitSystem === "US" ? "active" : ""} onClick={() => onUnitSystemChange("US")}>
              Imperial (in)
            </button>
          </div>
        </div>
        <StepReaderRow />
        <ProjectMenuTools onOpenValidationGallery={onOpenValidationGallery} onOpenShortcutGuide={onOpenShortcutGuide} />
        <ProjectMenuLinks />
      </div>
    </>
  );
}

function projectSummary({ studyCount, savedAt }: LibraryEntry): string {
  return `${studyCount === 1 ? "1 study" : `${studyCount} studies`} · saved ${SAVED_AT.format(savedAt)}`;
}

/**
 * The validation gallery and keyboard guide. Choosing one closes this menu and
 * opens that dialog, whose focus trap returns focus to the project's name.
 */
export function ProjectMenuTools({ onOpenValidationGallery, onOpenShortcutGuide }: { onOpenValidationGallery: () => void; onOpenShortcutGuide: () => void }) {
  return (
    <div className="project-menu-row project-menu-tools" role="group" aria-labelledby="project-menu-tools">
      <span id="project-menu-tools">Tools</span>
      <button type="button" className="secondary" onClick={onOpenValidationGallery}>
        <FlaskConical size={14} aria-hidden="true" />Compare the solver with known answers
      </button>
      <button type="button" className="secondary" onClick={onOpenShortcutGuide}>
        <Keyboard size={14} aria-hidden="true" />Keyboard shortcuts
      </button>
    </div>
  );
}

/** The guide, the ways to reach and support the makers, and who they are. */
export function ProjectMenuLinks() {
  return (
    <div className="project-menu-links">
      <a href={GUIDE_URL} target="_blank" rel="noreferrer">User guide</a>
      <a href={FEEDBACK_URL} target="_blank" rel="noreferrer">Feedback</a>
      <a href={GITHUB_URL} target="_blank" rel="noreferrer">GitHub</a>
      {/* A browser that reopens a project never shows the start page, which says this too. */}
      <a href={COUNTING_URL} target="_blank" rel="noreferrer">App opens are counted</a>
      <KofiLink />
      <a href={BUILDER_URL} target="_blank" rel="noreferrer">Built by Esau Engineering</a>
    </div>
  );
}
