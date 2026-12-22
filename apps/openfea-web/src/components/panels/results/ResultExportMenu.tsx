import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Boxes, ChevronDown, FileCode2, FileDown, FileImage, FolderDown, Table2 } from "lucide-react";
import { useFocusTrap } from "../../../hooks/useFocusTrap";
import { getViewportTooltipPosition } from "../../../tooltipPosition";
import { themedPortalRoot } from "../PanelChrome";
import type { RightPanelProps } from "../RightPanelProps";

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

type ResultExportItem = {
  id: string;
  label: string;
  busyLabel: string;
  busy: boolean;
  disabled?: boolean;
  icon: ReactNode;
  run: () => void;
};

/**
 * Collapses the result download actions into one "Export" trigger plus a
 * popover menu so the Results panel keeps a single primary action ("Generate
 * report") instead of a column of five equally weighted buttons. While an
 * export is running the trigger itself carries that item's busy label, so the
 * state stays visible without reopening the menu.
 */
export type ResultExportMenuSource = Pick<RightPanelProps, "onExportResultPng" | "onExportResultHtml" | "onExportResultData" | "onSaveProject" | "pngExportBusy" | "htmlExportBusy" | "dataExportBusy" | "reportDisabled">;

/**
 * The secondary result downloads, shared by every analysis type. Thermal used to
 * stack five identical buttons and modal two, beside static's single primary
 * action plus menu. `scope` names what the data exports contain.
 */
export function resultExportMenuItems(source: ResultExportMenuSource, scope: "state" | "mode"): ResultExportItem[] {
  const { onExportResultPng, onExportResultHtml, onExportResultData, onSaveProject, pngExportBusy = false, htmlExportBusy = false, dataExportBusy = null, reportDisabled = false } = source;
  const scopeLabel = scope === "mode" ? "Selected-mode" : "Selected-state";
  return [
    ...(onExportResultPng && scope === "state" ? [{
      id: "png",
      label: "PNG image",
      busyLabel: "Exporting PNG…",
      busy: pngExportBusy,
      disabled: reportDisabled,
      icon: <FileImage size={16} />,
      run: () => void onExportResultPng()
    }] : []),
    ...(onExportResultHtml && scope === "state" ? [{
      id: "html",
      label: "Offline HTML",
      busyLabel: "Packaging HTML…",
      busy: htmlExportBusy,
      disabled: reportDisabled,
      icon: <FileCode2 size={16} />,
      run: () => void onExportResultHtml()
    }] : []),
    ...(onExportResultData ? [{
      id: "csv",
      label: `${scopeLabel} CSV`,
      busyLabel: "Exporting CSV…",
      busy: dataExportBusy === "csv",
      disabled: reportDisabled,
      icon: <Table2 size={16} />,
      run: () => void onExportResultData("csv")
    }, {
      id: "vtu",
      label: `${scopeLabel} VTU`,
      busyLabel: "Exporting VTU…",
      busy: dataExportBusy === "vtu",
      disabled: reportDisabled,
      icon: <Boxes size={16} />,
      run: () => void onExportResultData("vtu")
    }] : []),
    // The project file bundles geometry, study setup and the stored results, so
    // it stays available while a run is in flight (unlike the result exports,
    // which need a settled result state).
    ...(onSaveProject ? [{
      id: "project",
      label: "Full project file",
      busyLabel: "Saving project…",
      busy: false,
      icon: <FolderDown size={16} />,
      run: () => void onSaveProject()
    }] : [])
  ];
}

const EXPORT_MENU_MIN_WIDTH = 240;

/**
 * Arrow-key movement inside the Export menu (WAI-ARIA menu pattern): Up/Down wrap
 * through the enabled items, Home/End jump to the ends. Returns the index to focus,
 * or null when the key is not a menu navigation key or nothing is focusable.
 */
export function exportMenuFocusIndex(key: string, currentIndex: number, itemCount: number): number | null {
  if (itemCount <= 0) return null;
  if (key === "Home") return 0;
  if (key === "End") return itemCount - 1;
  if (key === "ArrowDown") return currentIndex < 0 ? 0 : (currentIndex + 1) % itemCount;
  if (key === "ArrowUp") return currentIndex < 0 ? itemCount - 1 : (currentIndex - 1 + itemCount) % itemCount;
  return null;
}

export function ResultExportMenu({ items }: { items: ResultExportItem[] }) {
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useFocusTrap<HTMLDivElement>(open, () => setOpen(false));

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    const enabled = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
    const next = exportMenuFocusIndex(event.key, enabled.indexOf(document.activeElement as HTMLButtonElement), enabled.length);
    if (next === null) return;
    event.preventDefault();
    enabled[next]?.focus();
  }
  const busyItem = items.find((item) => item.busy) ?? null;
  const allDisabled = items.every((item) => item.disabled);

  const updateMenuPosition = useCallback(() => {
    const trigger = containerRef.current;
    if (!trigger || typeof window === "undefined") return;
    const triggerRect = trigger.getBoundingClientRect();
    const menuRect = menuRef.current?.getBoundingClientRect();
    // Never narrower than its items: in the Results footer the trigger is ~100px wide,
    // and a menu that narrow wrapped every item and ran off the bottom of the screen.
    const menuWidth = Math.max(triggerRect.width, EXPORT_MENU_MIN_WIDTH);
    const position = getViewportTooltipPosition({
      triggerRect,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      tooltip: { width: menuWidth, height: menuRect?.height || 188 },
      gap: 4,
      margin: 12
    });
    setMenuStyle({ top: position.top, left: position.left, width: menuWidth });
  }, [menuRef]);

  useIsomorphicLayoutEffect(() => {
    if (!open) return;
    updateMenuPosition();
    // The first pass guesses the menu's height; measure again once it has rendered so
    // a menu opened from the footer flips above its trigger by its real height.
    const frame = window.requestAnimationFrame(updateMenuPosition);
    return () => window.cancelAnimationFrame(frame);
  }, [open, updateMenuPosition]);

  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    window.addEventListener("resize", updateMenuPosition);
    window.addEventListener("scroll", updateMenuPosition, true);
    return () => {
      window.removeEventListener("resize", updateMenuPosition);
      window.removeEventListener("scroll", updateMenuPosition, true);
    };
  }, [open, updateMenuPosition]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!containerRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [menuRef, open]);

  if (items.length === 0) return null;

  return (
    <div className="export-menu" ref={containerRef}>
      <button
        ref={triggerRef}
        className="secondary wide export-menu-trigger"
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={allDisabled}
        onClick={() => setOpen((current) => !current)}
      >
        <FileDown size={18} />
        {busyItem ? busyItem.busyLabel : "Export"}
        <ChevronDown className="export-menu-caret" size={16} />
      </button>
      {open && typeof document !== "undefined" && createPortal(
        <div
          className="export-menu-popover export-menu-popover--floating"
          role="menu"
          aria-label="Export formats"
          ref={menuRef}
          style={menuStyle}
          onKeyDown={handleMenuKeyDown}
        >
          {items.map((item) => (
            <button
              key={item.id}
              className="export-menu-item"
              type="button"
              role="menuitem"
              disabled={item.disabled || busyItem !== null}
              onClick={() => {
                setOpen(false);
                item.run();
              }}
            >
              {item.icon}
              {item.busy ? item.busyLabel : item.label}
            </button>
          ))}
        </div>,
        themedPortalRoot(containerRef.current)
      )}
    </div>
  );
}
