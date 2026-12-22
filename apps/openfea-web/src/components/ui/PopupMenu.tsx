import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";

export interface PopupMenuItem {
  id: string;
  label: string;
  shortcut?: string;
  /** Why it cannot be chosen now. */
  unavailable?: string;
  destructive?: boolean;
  run: () => void;
}

interface PopupMenuProps {
  label: string;
  items: readonly PopupMenuItem[];
  /** The corner to open from, in viewport coordinates. */
  at: { x: number; y: number };
  /** An element of the themed app shell, which the menu opens inside of. */
  anchor: Element;
  onClose: () => void;
}

const VIEWPORT_MARGIN = 8;

/** A menu opened at a point. Focus goes to its first item and back to where it was when it closes. */
export function PopupMenu({ label, items, at, anchor, onClose }: PopupMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState(at);

  useLayoutEffect(() => {
    const { width, height } = menuRef.current!.getBoundingClientRect();
    setPosition({
      x: Math.max(VIEWPORT_MARGIN, Math.min(at.x, window.innerWidth - width - VIEWPORT_MARGIN)),
      y: Math.max(VIEWPORT_MARGIN, Math.min(at.y, window.innerHeight - height - VIEWPORT_MARGIN))
    });
  }, [at]);

  useEffect(() => {
    const previous = document.activeElement;
    menuItems(menuRef.current)[0]?.focus();
    return () => {
      // An item that moved focus itself, such as Rename, keeps it.
      if (previous instanceof HTMLElement && (document.activeElement === document.body || document.activeElement === null)) previous.focus();
    };
  }, []);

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
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            tabIndex={-1}
            className={item.destructive ? "destructive" : undefined}
            aria-disabled={item.unavailable ? true : undefined}
            title={item.unavailable}
            onClick={() => {
              if (item.unavailable) return;
              onClose();
              item.run();
            }}
          >
            <span>{item.label}</span>
            {item.shortcut ? <kbd>{item.shortcut}</kbd> : null}
          </button>
        ))}
      </div>
    </>,
    anchor.closest(".app-shell") ?? document.body
  );
}

function menuItems(menu: HTMLElement | null): HTMLButtonElement[] {
  return menu ? [...menu.querySelectorAll<HTMLButtonElement>("[role=menuitem]")] : [];
}
