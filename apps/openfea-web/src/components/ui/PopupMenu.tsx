import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, type LucideIcon } from "lucide-react";

export interface PopupMenuItem {
  id: string;
  label: string;
  /** What the label alone does not say, on a second line. */
  detail?: string;
  /** One of several choices, or a switch of its own; `checked` is its state. */
  role?: "menuitemradio" | "menuitemcheckbox";
  checked?: boolean;
  /** Stands in the place of the check mark. One that is chosen has the ground of a choice then. */
  icon?: LucideIcon;
  shortcut?: string;
  /** Why it cannot be chosen now. */
  unavailable?: string;
  destructive?: boolean;
  /** Has a line above it, unless it is the first. */
  startsGroup?: boolean;
  run: (withKeyboard: boolean) => void;
}

interface PopupMenuProps {
  label: string;
  items: readonly PopupMenuItem[];
  /** The corner to open from, in viewport coordinates. */
  at: { x: number; y: number };
  /** An element of the themed screen, which the menu opens inside of. */
  anchor: Element;
  onClose: () => void;
}

const VIEWPORT_MARGIN = 8;

/** A menu opened at a point. Focus goes to the chosen item, or else the first, and back to where it was when it closes. */
export function PopupMenu({ label, items, at, anchor, onClose }: PopupMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [previous] = useState(() => document.activeElement);
  const [position, setPosition] = useState(at);
  const reasons = items.map(({ unavailable }) => unavailable);
  // What holds several back is said once, above them all.
  const sharedReason = reasons.find((reason, index) => reason !== undefined && reasons.indexOf(reason) !== index);
  const reasonId = useId();

  useLayoutEffect(() => {
    const before = anchor.getBoundingClientRect();
    const place = () => {
      const { width, height } = menuRef.current!.getBoundingClientRect();
      // Turning a phone moves what the menu belongs to.
      const { left, top } = anchor.getBoundingClientRect();
      // Below a button there may be no room, but above it.
      const opensAbove = at.y === before.bottom && at.y + top - before.top + height > window.innerHeight - VIEWPORT_MARGIN && top - height >= VIEWPORT_MARGIN;
      setPosition({
        x: Math.max(VIEWPORT_MARGIN, Math.min(at.x + left - before.left, window.innerWidth - width - VIEWPORT_MARGIN)),
        y: opensAbove ? top - height : Math.max(VIEWPORT_MARGIN, Math.min(at.y + top - before.top, window.innerHeight - height - VIEWPORT_MARGIN))
      });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [at, anchor]);

  useEffect(() => {
    const buttons = menuItems(menuRef.current);
    (buttons.find((button) => button.matches('[role="menuitemradio"][aria-checked="true"]')) ?? buttons[0])?.focus();
    return () => {
      // An item that moved focus itself, such as Rename, keeps it.
      if (previous instanceof HTMLElement && (document.activeElement === document.body || document.activeElement === null)) previous.focus();
    };
  }, [previous]);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    event.stopPropagation();
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      return onClose();
    }
    const buttons = menuItems(menuRef.current);
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const target = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: buttons.length - 1 }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    buttons[(target + buttons.length) % buttons.length]?.focus();
  }

  return createPortal(
    <>
      <div className="popup-menu-backdrop" aria-hidden="true" onMouseDown={onClose} onContextMenu={(event) => { event.preventDefault(); onClose(); }} />
      <div ref={menuRef} className="popup-menu" role="menu" aria-label={label} style={{ left: position.x, top: position.y }} onKeyDown={handleKeyDown}>
        {sharedReason ? <p id={reasonId} role="presentation">{sharedReason}</p> : null}
        {items.map((item, index) => {
          const isShared = item.unavailable !== undefined && item.unavailable === sharedReason;
          return (
            <Fragment key={item.id}>
              {item.startsGroup && index > 0 ? <div role="separator" /> : null}
              <button
                type="button"
                role={item.role ?? "menuitem"}
                aria-checked={item.role ? item.checked === true : undefined}
                tabIndex={-1}
                className={item.destructive ? "destructive" : undefined}
                aria-disabled={item.unavailable ? true : undefined}
                aria-describedby={isShared ? reasonId : undefined}
                onClick={(event) => {
                  if (item.unavailable) return;
                  onClose();
                  item.run(event.detail === 0);
                }}
              >
                {item.icon ? <item.icon className="popup-menu-icon" size={16} aria-hidden="true" /> : item.role ? <Check className="popup-menu-check" size={14} aria-hidden="true" /> : null}
                <span>{item.label}{item.detail ? <small>{item.detail}</small> : null}{item.unavailable && !isShared ? <small>{item.unavailable}</small> : null}</span>
                {item.shortcut ? <kbd>{item.shortcut}</kbd> : null}
              </button>
            </Fragment>
          );
        })}
      </div>
    </>,
    anchor.closest(".app-shell, .theme-scope") ?? document.body
  );
}

/** A button with a menu below it. */
export function MenuButton({ label, title = label, menuLabel = label, items, children, ...button }: {
  label: string;
  title?: string;
  menuLabel?: string;
  items: () => readonly PopupMenuItem[];
  children: ReactNode;
} & Pick<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "disabled" | "tabIndex">) {
  const [open, setOpen] = useState<Pick<PopupMenuProps, "at" | "anchor"> | null>(null);
  return (
    <>
      <button type="button" {...button} aria-label={label} aria-haspopup="menu" aria-expanded={open !== null} title={title} onClick={({ currentTarget }) => {
        const { left, bottom } = currentTarget.getBoundingClientRect();
        setOpen({ at: { x: left, y: bottom }, anchor: currentTarget });
      }}>{children}</button>
      {open ? <PopupMenu label={menuLabel} items={items()} {...open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

function menuItems(menu: HTMLElement | null): HTMLButtonElement[] {
  return menu ? [...menu.querySelectorAll<HTMLButtonElement>("[role^=menuitem]")] : [];
}
