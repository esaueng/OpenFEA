import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { STRESS_RAMP } from "../resultColorScale";

const css = readFileSync(resolve(__dirname, "app.css"), "utf8").replace(/\r\n/g, "\n");
const tokens = readFileSync(resolve(__dirname, "../theme/tokens.css"), "utf8");
const cadViewer = readFileSync(resolve(__dirname, "../components/CadViewer.tsx"), "utf8");
const appSource = readFileSync(resolve(__dirname, "../WorkspaceApp.tsx"), "utf8");
const rightPanel = [
  "RightPanel.tsx",
  "panels/PanelChrome.tsx",
  "panels/RightPanelProps.tsx"
].map((relative) => readFileSync(resolve(__dirname, "../components", relative), "utf8")).join("\n");
const bottomPanel = readFileSync(resolve(__dirname, "../components/BottomPanel.tsx"), "utf8");
const lightThemeBlock = tokens.match(/\.theme-light\s*\{(?<body>[\s\S]*?)\n\}/)?.groups?.body ?? "";

function lightToken(name: string) {
  const match = lightThemeBlock.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`));
  if (!match?.[1]) throw new Error(`Missing light token ${name}`);
  return match[1];
}

function luminance(hex: string) {
  const channels = hex.match(/[0-9a-fA-F]{2}/g)?.map((channel) => {
    const value = parseInt(channel, 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  if (!channels || channels.length !== 3) throw new Error(`Invalid hex color ${hex}`);
  const [red, green, blue] = channels as [number, number, number];

  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrastRatio(foreground: string, background: string) {
  const light = Math.max(luminance(foreground), luminance(background));
  const dark = Math.min(luminance(foreground), luminance(background));
  return (light + 0.05) / (dark + 0.05);
}

function cssRule(selector: string) {
  return css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{(?<body>[\\s\\S]*?)\\n\\}`))?.groups?.body ?? "";
}

/** The rule whose selector list starts a line with exactly `selector`, so a longer
 *  selector that merely ends the same way (a theme override) cannot shadow it. */
function baseRule(selector: string) {
  return css.match(new RegExp(`^${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{(?<body>[\\s\\S]*?)\\n\\}`, "m"))?.groups?.body ?? "";
}

/** A control dimension in px, resolving `var(--control-h-*)` through tokens.css. */
function resolvedControlPx(rule: string, property: "min-height" | "height" | "width"): number {
  const value = rule.match(new RegExp(`(?:^|[\\s;])${property}:\\s*([^;]+);`))?.[1]?.trim() ?? "";
  const token = value.match(/^var\((--control-h-[a-z]+)\)$/)?.[1];
  const resolved = token ? tokens.match(new RegExp(`${token}:\\s*([^;]+);`))?.[1]?.trim() ?? "" : value;
  return Number.parseFloat(resolved.replace(/px$/, ""));
}

describe("app CSS", () => {
  test("floats the workspace notice over the viewer without taking layout space", () => {
    const notice = baseRule(".workspace-notice");
    expect(notice).toMatch(/position:\s*absolute;/);
    expect(notice).toMatch(/top:\s*var\(--sp-3\);/);
    expect(notice).toMatch(/right:\s*var\(--sp-3\);/);
    expect(notice).not.toMatch(/margin:/);
    // It sits over the model, so its fill must be opaque.
    expect(notice).not.toMatch(/background:[^;]*transparent\)/);
    expect(baseRule(".viewer-column")).toMatch(/position:\s*relative;/);
    // In-scene <Html> labels set their own z-index; the viewer contains them.
    expect(baseRule(".viewer-shell")).toMatch(/isolation:\s*isolate;/);
  });

  test("centers model import progress over the viewer", () => {
    const importOverlay = cssRule(".viewer-import-overlay");

    expect(cadViewer).toContain('aria-busy={props.importingModelFilename ? true : undefined}');
    expect(cadViewer).toContain('className="viewer-import-overlay" role="status"');
    expect(cadViewer).toContain("Large files may take a while.");
    expect(importOverlay).toMatch(/position:\s*absolute/);
    expect(importOverlay).toMatch(/inset:\s*0/);
    expect(importOverlay).toMatch(/place-items:\s*center/);
    expect(importOverlay).toMatch(/z-index:\s*var\(--z-viewer-import-overlay\)/);
    expect(tokens).toMatch(/--z-viewer-import-overlay:\s*20;/);
  });

  test("stacks app layers through the shared z-index scale", () => {
    // Every app-level layer resolves through a token so the stacking order is
    // readable in one place. Bare z-index values are still allowed for ordering
    // siblings inside a single component's stacking context.
    const scale = ["--z-base", "--z-viewer-overlay", "--z-sticky-topbar", "--z-log-drawer", "--z-viewer-import-overlay",
      "--z-popover-backdrop", "--z-popover", "--z-modal-backdrop", "--z-gallery-backdrop",
      "--z-tooltip", "--z-skip-link"];
    const depths = scale.map((name) => {
      const match = tokens.match(new RegExp(`${name}:\\s*(\\d+);`));
      if (!match?.[1]) throw new Error(`Missing z-index token ${name}`);
      return Number(match[1]);
    });
    expect(depths).toEqual([...depths].sort((left, right) => left - right));
    expect(new Set(depths).size).toBe(depths.length);

    const bareDepths = [...css.matchAll(/z-index:\s*(\d+);/gu)].map((match) => Number(match[1]));
    expect(bareDepths.every((depth) => depth === 1), `unnamed app layer depth in app.css: ${bareDepths.filter((depth) => depth !== 1).join(", ")}`).toBe(true);
  });

  test("modal dialogs cover every popover, the storage card included", () => {
    const depth = (name: string) => Number(tokens.match(new RegExp(`${name}:\\s*(\\d+);`))?.[1]);
    expect(baseRule(".storage-recovery-card")).toMatch(/z-index:\s*var\(--z-popover\)/);
    expect(baseRule(".workflow-modal-backdrop")).toMatch(/z-index:\s*var\(--z-modal-backdrop\)/);
    expect(depth("--z-modal-backdrop")).toBeGreaterThan(depth("--z-popover"));
    expect(depth("--z-popover")).toBeGreaterThan(depth("--z-popover-backdrop"));
  });

  test("does not ship the removed viewer reset HUD button styles", () => {
    expect(css).not.toContain(".viewer-hud");
    expect(css).not.toContain(".viewer-reset");
  });

  test("lightens the analysis legend in light mode", () => {
    expect(css).toMatch(/\.theme-light\s+\.analysis-legend\s*\{[\s\S]*?background:\s*rgba\(255,\s*255,\s*255,\s*0\.88\)/);
    expect(css).toMatch(/\.theme-light\s+\.analysis-legend\s*\{[\s\S]*?color:\s*var\(--color-text\)/);
    expect(css).toMatch(/\.theme-light\s+\.analysis-legend\s+\.legend-scale\s*\{[\s\S]*?border-color:\s*rgba\(82,\s*103,\s*130,\s*0\.24\)/);
  });

  test("makes the analysis legend larger by default with a bottom-right resize handle", () => {
    const analysisLegend = cssRule(".analysis-legend");
    const resizeHandle = cssRule(".analysis-legend-resize");
    const resizeHandleAfter = cssRule(".analysis-legend-resize::after");

    expect(analysisLegend).toMatch(/top:\s*12px/);
    expect(analysisLegend).toMatch(/left:\s*12px/);
    expect(analysisLegend).not.toMatch(/bottom:/);
    expect(analysisLegend).toMatch(/width:\s*360px/);
    expect(analysisLegend).toMatch(/min-width:\s*280px/);
    expect(analysisLegend).toMatch(/min-height:\s*154px/);
    expect(analysisLegend).toMatch(/max-width:\s*calc\(100%\s*-\s*24px\)/);
    expect(analysisLegend).toMatch(/max-height:\s*calc\(100%\s*-\s*24px\)/);
    expect(analysisLegend).toMatch(/overflow:\s*hidden/);
    expect(analysisLegend).toMatch(/resize:\s*none/);
    expect(analysisLegend).toMatch(/pointer-events:\s*auto/);
    expect(analysisLegend).toMatch(/align-content:\s*start/);
    expect(analysisLegend).toMatch(/font-size:\s*calc\(var\(--fs-mini\)\s*\*\s*var\(--analysis-legend-scale,\s*1\)\)/);
    expect(analysisLegend).toMatch(/gap:\s*calc\(6px\s*\*\s*var\(--analysis-legend-scale,\s*1\)\)\s+calc\(12px\s*\*\s*var\(--analysis-legend-scale,\s*1\)\)/);
    expect(analysisLegend).toMatch(/padding:\s*calc\(12px\s*\*\s*var\(--analysis-legend-scale,\s*1\)\)\s+calc\(14px\s*\*\s*var\(--analysis-legend-scale,\s*1\)\)\s+calc\(8px\s*\*\s*var\(--analysis-legend-scale,\s*1\)\)/);
    expect(resizeHandle).toMatch(/position:\s*absolute/);
    expect(resizeHandle).toMatch(/bottom:\s*0/);
    expect(resizeHandle).toMatch(/right:\s*0/);
    expect(resizeHandle).toMatch(/z-index:\s*1/);
    expect(resizeHandle).toMatch(/cursor:\s*nwse-resize/);
    expect(resizeHandleAfter).toMatch(/border-bottom:\s*2px\s+solid/);
    expect(resizeHandleAfter).toMatch(/border-right:\s*2px\s+solid/);
    // The Min/Max caption row is gone; the mesh-count line is last and clears the grip.
    expect(css).not.toContain(".legend-extrema");
    expect(cssRule(".analysis-legend .legend-meta")).toMatch(/padding-right:\s*calc\(var\(--sp-5\)/);
  });

  test("scales result legend visual elements with resized content", () => {
    const legendScale = cssRule(".legend-scale");
    expect(legendScale).toMatch(/height:\s*calc\(10px\s*\*\s*var\(--analysis-legend-scale,\s*1\)\)/);
    expect(legendScale).not.toMatch(/background:/);
    expect(css).not.toContain(".analysis-legend.safety-scale");
    expect(cadViewer).toContain('style={{ background: resultScaleCssGradient(colorScale) }}');
    // Tick values sit at the legend's base size: at 0.9x they rendered below 10px.
    expect(cssRule(".legend-values")).toMatch(/font-size:\s*calc\(var\(--fs-mini\)\s*\*\s*var\(--analysis-legend-scale,\s*1\)\)/);
  });

  test("styles workspace keyboard shortcut hints", () => {
    const workflowNavButton = cssRule(".workflow-nav button");
    const workflowNavKbd = cssRule(".workflow-nav kbd");
    const shortcutGuide = cssRule(".shortcut-guide");
    const shortcutList = cssRule(".shortcut-list");
    const shortcutItem = cssRule(".shortcut-item");
    const shortcutKey = cssRule(".shortcut-key");
    const shortcutPopover = cssRule(".shortcut-popover");
    const shortcutBackdrop = cssRule(".shortcut-popover-backdrop");

    expect(workflowNavButton).toMatch(/display:\s*flex/);
    expect(workflowNavButton).toMatch(/justify-content:\s*space-between/);
    expect(workflowNavKbd).toMatch(/font-family:\s*var\(--font-mono\)/);
    expect(workflowNavKbd).toMatch(/border:\s*var\(--border-thin\)/);
    expect(shortcutGuide).toMatch(/border:\s*var\(--border-thin\)/);
    expect(shortcutList).toMatch(/grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
    expect(shortcutItem).toMatch(/grid-template-columns:\s*auto\s+minmax\(0,\s*1fr\)/);
    expect(shortcutKey).toMatch(/font-family:\s*var\(--font-mono\)/);
    expect(shortcutPopover).toMatch(/position:\s*absolute/);
    expect(shortcutPopover).toMatch(/box-shadow:\s*var\(--shadow-panel\)/);
    expect(shortcutBackdrop).toMatch(/position:\s*fixed/);
    expect(shortcutBackdrop).toMatch(/inset:\s*0/);
    expect(shortcutBackdrop).toMatch(/z-index:\s*var\(--z-popover-backdrop\)/);
  });

  test("keeps compact interactive controls at least 24px high", () => {
    // Resolved through the control tier, so the guarantee holds whether a rule states
    // the size or takes --control-h-sm.
    expect(resolvedControlPx(baseRule(".step-nav-step"), "min-height")).toBeGreaterThanOrEqual(24);
    expect(resolvedControlPx(baseRule(".tooltip-trigger"), "width")).toBeGreaterThanOrEqual(24);
    expect(resolvedControlPx(baseRule(".tooltip-trigger"), "height")).toBeGreaterThanOrEqual(24);
    expect(resolvedControlPx(baseRule(".status-tabs button"), "min-height")).toBeGreaterThanOrEqual(24);
  });

  test("keeps the Results export menu in the viewport instead of clipping it inside the mobile panel", () => {
    const floatingExportMenu = cssRule(".export-menu-popover.export-menu-popover--floating");

    expect(floatingExportMenu).toMatch(/position:\s*fixed/);
    expect(floatingExportMenu).toMatch(/right:\s*auto/);
    expect(floatingExportMenu).toMatch(/max-height:\s*calc\(100vh\s*-\s*24px\)/);
    expect(floatingExportMenu).toMatch(/overflow-y:\s*auto/);
  });

  test("balances the four Run analysis types in a two-column grid", () => {
    const runAnalysisType = cssRule(".segmented.run-analysis-type");
    const evenButtons = cssRule(".segmented.run-analysis-type button:nth-child(2n)");
    const firstRowButtons = cssRule(".segmented.run-analysis-type button:nth-child(-n + 2)");

    expect(runAnalysisType).toMatch(/grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
    expect(evenButtons).toMatch(/border-right:\s*0/);
    expect(firstRowButtons).toMatch(/border-bottom:\s*var\(--border-thin\)/);
  });

  test("balances the four sample analysis types in a two-column grid", () => {
    const sampleAnalysisType = cssRule(".segmented.sample-analysis-type-grid");
    const evenButtons = cssRule(".segmented.sample-analysis-type-grid button:nth-child(2n)");
    const firstRowButtons = cssRule(".segmented.sample-analysis-type-grid button:nth-child(-n + 2)");

    expect(sampleAnalysisType).toMatch(/grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
    expect(evenButtons).toMatch(/border-right:\s*0/);
    expect(firstRowButtons).toMatch(/border-bottom:\s*var\(--border-thin\)/);
  });

  test("keeps light mode shared text colors above contrast requirements", () => {
    const lightSurface = lightToken("--color-surface");
    const textTokens = ["--color-text", "--color-text-muted", "--color-text-subtle", "--color-accent", "--color-warning", "--color-error", "--color-success"];

    for (const token of textTokens) {
      expect(contrastRatio(lightToken(token), lightSurface), token).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("uses primary text for panel titles", () => {
    expect(cssRule(".panel-section h2")).toMatch(/color:\s*var\(--color-text\)/);
  });

  test("styles the beta release tag with blue accent colors", () => {
    const betaTag = cssRule(".beta-tag");

    expect(betaTag).toMatch(/color:\s*var\(--color-accent\)/);
    expect(betaTag).toMatch(/background:\s*var\(--color-accent-dim\)/);
    expect(betaTag).toMatch(/border:\s*1px\s+solid\s+var\(--color-accent-border\)/);
  });

  test("keeps the start screen scrollable when it outgrows a short viewport", () => {
    const startScreen = cssRule(".start-screen");

    // The sample menu is taller than a 600px viewport, and html/body are
    // overflow:hidden, so .start-screen is the only box that can scroll it.
    // It can only do that while its own height is constrained: under
    // `min-height: 100%` it grows to fit its content instead, overflow:auto
    // finds nothing to scroll, and the Load button becomes unreachable.
    expect(startScreen).toMatch(/\n\s*height:\s*100%/);
    expect(startScreen).not.toMatch(/min-height:\s*100%/);
    expect(startScreen).toMatch(/overflow:\s*auto/);

    // Constraining the height alone clips the top: a centred flex item that
    // overflows does so in both directions, and the part above the scroll
    // origin cannot be reached. `safe` degrades to start-alignment exactly
    // then. The bare `center` before it is the fallback for engines that drop
    // the `safe` keyword, so both must be present and in that order.
    const alignments = [...startScreen.matchAll(/align-items:\s*([^;]+);/g)].map((match) => (match[1] ?? "").trim());
    expect(alignments).toEqual(["center", "safe center"]);
  });

  test("lays the start screen out as one column with three-up actions and samples (plan 035, 5)", () => {
    const startColumn = cssRule(".start-column");
    const actionGrid = cssRule(".start-action-grid");
    const sampleGrid = cssRule(".start-sample-grid");
    const recentEmpty = cssRule(".recent-projects-empty");
    // Every 980px block, not the first: the top-bar stepper has its own one earlier in the file.
    const narrowTier = [...css.matchAll(/@media \(max-width: 980px\) \{(?<body>[\s\S]*?)\n\}/g)].map((match) => match.groups?.body ?? "").join("\n");

    expect(startColumn).toMatch(/width:\s*min\(880px,\s*100%\)/);
    expect(startColumn).toMatch(/z-index:\s*1/);
    expect(actionGrid).toMatch(/grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
    expect(sampleGrid).toMatch(/grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
    expect(narrowTier).toMatch(/\.start-action-grid,\n\s*\.start-sample-grid \{\n\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
    expect(recentEmpty).toMatch(/border:\s*1px dashed var\(--color-border-strong\)/);
    // The sample-menu page and its Back/Load controls are gone.
    expect(css).not.toContain(".start-brand.sample-menu-open");
    expect(css).not.toContain(".start-menu-back");
    expect(css).not.toContain(".start-menu-load");
  });

  test("uses sentence-case section labels on the start screen, not mono eyebrows", () => {
    const sectionTitle = cssRule(".start-section-header h2");
    expect(sectionTitle).toMatch(/font-size:\s*var\(--fs-md\)/);
    expect(sectionTitle).not.toMatch(/text-transform/);
    expect(baseRule(".recent-projects h2")).not.toMatch(/text-transform:\s*uppercase/);
  });

  test("uses the start screen background for the required simulation type screen", () => {
    const simulationTypeScreen = cssRule(".simulation-type-screen");
    const simulationTypeGrid = cssRule(".simulation-type-screen::before");

    expect(simulationTypeScreen).toMatch(/radial-gradient\(ellipse\s+80%\s+50%\s+at\s+50%\s+0%/);
    expect(simulationTypeGrid).toMatch(/background-size:\s*42px\s+42px/);
  });

  test("frames simulation showcase renders with native overlays", () => {
    const showcase = cssRule(".analysis-showcase");
    const showcaseImg = cssRule(".analysis-showcase img");
    const overlay = cssRule(".analysis-showcase-overlay");
    const activeShowcase = cssRule(".simulation-choice-card.active .analysis-showcase");

    expect(showcase).toMatch(/position:\s*relative/);
    expect(showcase).toMatch(/aspect-ratio:\s*2\s*\/\s*1/);
    expect(showcase).toMatch(/overflow:\s*hidden/);
    expect(showcaseImg).toMatch(/object-fit:\s*cover/);
    expect(overlay).toMatch(/position:\s*absolute/);
    expect(overlay).toMatch(/pointer-events:\s*none/);
    expect(activeShowcase).toMatch(/border-color:\s*color-mix\(in srgb,\s*var\(--color-accent\)\s*72%,\s*transparent\)/);
  });

  test("keeps the start screen footer in the column, local status left and credits right", () => {
    const startFooter = cssRule(".start-footer");
    const startFooterLinks = cssRule(".start-footer a");
    const localRuntime = cssRule(".local-runtime");

    // In flow, not absolutely positioned: the taller column would run under it.
    expect(startFooter).not.toMatch(/position:\s*absolute/);
    expect(startFooter).toMatch(/display:\s*flex/);
    expect(startFooter).toMatch(/justify-content:\s*space-between/);
    expect(startFooter).toMatch(/align-items:\s*baseline/);
    expect(startFooterLinks).toMatch(/color:\s*inherit/);
    expect(localRuntime).toMatch(/color:\s*inherit/);
  });

  test("styles the Ko-fi action as a warm donate link", () => {
    const donateLink = cssRule(".donate-link");
    const coffeeMark = cssRule(".coffee-mark");
    const coffeeLabel = cssRule(".coffee-label");
    const coffeeLetter = cssRule(".coffee-letter");
    const activeMug = cssRule(".donate-link.coffee-animating .coffee-mark svg");
    const activeSteam = cssRule(".donate-link.coffee-animating .coffee-steam");
    const activeSparkle = cssRule(".donate-link.coffee-animating .coffee-sparkle");
    const activeLetter = cssRule(".donate-link.coffee-animating .coffee-letter");

    expect(donateLink).toMatch(/color:\s*#ffd6a3/);
    expect(donateLink).toMatch(/text-transform:\s*none/);
    expect(coffeeMark).toMatch(/position:\s*relative/);
    expect(coffeeLabel).toMatch(/display:\s*inline-flex/);
    expect(coffeeLetter).toMatch(/--coffee-letter-index:\s*0/);
    expect(activeMug).toMatch(/animation:\s*coffee-mug-lift/);
    expect(activeSteam).toMatch(/animation:\s*coffee-steam-rise/);
    expect(activeSparkle).toMatch(/animation:\s*coffee-sparkle-pop/);
    expect(activeLetter).toMatch(/animation:\s*coffee-letter-wave/);
    expect(activeLetter).toMatch(/animation-delay:\s*calc\(var\(--coffee-letter-index\)\s*\*\s*28ms\)/);
    expect(css).toContain("@keyframes coffee-mug-lift");
    expect(css).toContain("@keyframes coffee-steam-rise");
    expect(css).toContain("@keyframes coffee-sparkle-pop");
    expect(css).toContain("@keyframes coffee-letter-wave");
  });

  test("only underlines start screen footer links on hover", () => {
    const startFooterLinks = cssRule(".start-footer a");
    const startFooterLinkHover = cssRule(".start-footer a:hover,\n.start-footer a:focus-visible");

    expect(startFooterLinks).toMatch(/text-decoration:\s*none/);
    expect(startFooterLinkHover).toMatch(/text-decoration:\s*underline/);
  });

  test("does not draw a focus outline around range sliders", () => {
    const rangeInput = cssRule(".range-field input[type=\"range\"]");
    const rangeFocus = cssRule(".range-field input[type=\"range\"]:focus,\n.range-field input[type=\"range\"]:focus-visible");

    expect(rangeInput).toMatch(/border:\s*none/);
    expect(rangeInput).toMatch(/padding:\s*0/);
    expect(rangeFocus).toMatch(/outline:\s*none/);
    expect(rangeFocus).not.toMatch(/outline-offset/);

    // The suppressed outline is a decision about WHERE the ring goes, not whether there
    // is one: the thumb carries it instead. Without these the sliders are keyboard
    // operable with no visible focus state at all.
    const webkitFocusThumb = cssRule('.range-field input[type="range"]:focus-visible::-webkit-slider-thumb');
    const mozFocusThumb = cssRule('.range-field input[type="range"]:focus-visible::-moz-range-thumb');

    expect(webkitFocusThumb).toMatch(/var\(--color-accent\)/);
    expect(mozFocusThumb).toMatch(/var\(--color-accent\)/);
  });

  test("styles playback time as a passive playhead instead of a draggable slider", () => {
    const playbackRange = cssRule(".range-field input.playback-time-range");
    const playbackTrack = cssRule(".playback-time-track");
    const peakMarker = cssRule(".playback-peak-marker");
    const playbackWebkitThumb = cssRule(".range-field input.playback-time-range::-webkit-slider-thumb");
    const playbackMozThumb = cssRule(".range-field input.playback-time-range::-moz-range-thumb");

    expect(playbackRange).toMatch(/cursor:\s*default/);
    expect(playbackTrack).toMatch(/position:\s*relative/);
    expect(peakMarker).toMatch(/left:\s*var\(--playback-peak-position\)/);
    expect(peakMarker).toMatch(/border-bottom:\s*6px\s+solid\s+var\(--color-warning\)/);
    expect(playbackWebkitThumb).toMatch(/width:\s*6px/);
    expect(playbackWebkitThumb).toMatch(/border-radius:\s*3px/);
    expect(playbackMozThumb).toMatch(/width:\s*4px/);
    expect(playbackMozThumb).toMatch(/border-radius:\s*3px/);
  });
  test("sets status bar links in sentence case", () => {
    // They were forced lowercase ("feedback", "github") next to a capitalised donate link.
    expect(baseRule(".status-link")).not.toMatch(/text-transform:\s*lowercase/);
  });

  test("gives compact controls a 24px minimum target", () => {
    // WCAG 2.5.8. Measured before this: camera presets ~22px, the brand
    // control 18px, footer links 16-17px.
    for (const selector of [".brand-button", ".viewer-toolbar button,\n.viewer-toolbar-icon", ".status-link", ".status-attribution"]) {
      expect(resolvedControlPx(baseRule(selector), "min-height"), selector).toBeGreaterThanOrEqual(24);
    }
    // The resolver itself: the tier's small step is the WCAG 2.5.8 floor.
    expect(resolvedControlPx("min-height: var(--control-h-sm);", "min-height")).toBe(24);
  });

  test("styles the load row summary as a real button rather than a clickable row", () => {
    expect(css).toContain(".editable-summary-trigger {");
    expect(css).not.toContain(".editable-item.clickable");
  });

  test("keeps the status strip from overprinting itself when it runs out of room", () => {
    // The tab controls are fixed-size and .status-groups is the sibling built to give
    // way (min-width: 0, overflow: hidden, white-space: nowrap). With the default
    // flex-shrink the tabs were squeezed below their 121px min-content instead and the
    // "Logs" pill painted over the status text and then over the Ko-fi link.
    expect(cssRule(".status-tabs")).toMatch(/flex-shrink:\s*0/);
    expect(cssRule(".status-primary")).toMatch(/min-width:\s*0/);
    expect(cssRule(".status-primary")).toMatch(/overflow:\s*hidden/);
    expect(cssRule(".status-groups")).toMatch(/overflow:\s*hidden/);

    // Below the narrow tier the word no longer fits beside the controls. The dot still
    // carries the state, so the word is clipped rather than removed — same treatment the
    // collapsed rail gives its step labels — and stays in the accessibility tree.
    const narrowTier = css.match(/@media \(max-width: 640px\) \{(?<body>[\s\S]*?)\n\}/)?.groups?.body ?? "";
    const narrowRule = (selector: string) =>
      narrowTier.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&")}\\s*\\{(?<body>[^}]*)\\}`))
        ?.groups?.body ?? "";

    expect(narrowRule(".status-state-label")).toMatch(/clip:\s*rect\(0, 0, 0, 0\)/);
    expect(narrowRule(".coffee-label")).toMatch(/display:\s*none/);
    // display: none would drop the state from the accessibility tree entirely.
    expect(narrowRule(".status-state-label")).not.toMatch(/display:\s*none/);
    // The base rule keeps the Ko-fi wordmark laid out at full width.
    expect(cssRule(".coffee-label")).toMatch(/display:\s*inline-flex/);
  });

  test("covers the gap between the viewer mounting and the scene drawing", () => {
    // CadViewer's own render returns in tens of milliseconds; the seconds-long blank on a
    // cold boot is the Three scene building inside <Canvas>. The overlay is a DOM sibling
    // of the canvas so it paints in that first fast render.
    expect(cadViewer).toContain("<strong>Preparing the 3D view…</strong>");
    expect(cadViewer).toContain('<SceneFirstFrameSignal onPainted={handleScenePainted} />');
    // addAfterEffect fires AFTER a rendered frame; useFrame runs before one, so it would
    // clear the overlay a frame early. Matched against the function's own body.
    const signalBody = cadViewer.match(/function SceneFirstFrameSignal\([\s\S]*?\n\}/)?.[0] ?? "";
    expect(signalBody).toContain("addAfterEffect(");
    expect(signalBody).not.toContain("useFrame(");
    // Held back so a warm mount never flashes it, and bounded so a scene that never draws
    // leaves a bare viewport rather than a spinner promising a model that is not coming.
    expect(cadViewer).toMatch(/SCENE_LOADING_REVEAL_MS = \d+/);
    expect(cadViewer).toMatch(/SCENE_LOADING_TIMEOUT_MS = \d+/);
    expect(cadViewer).toContain('setSceneLoadingPhase("expired")');
    // Never stacked on top of the model-import overlay.
    expect(cadViewer).toContain('{!props.importingModelFilename && !scenePainted && sceneLoadingPhase === "visible" ? (');
  });

  test("gives the viewer's loading fallback the same treatment as the import overlay", () => {
    // .viewer-loading had no rule at all, so the Suspense fallback rendered unstyled text
    // in the corner of a black box — the first thing a returning user sees on a cold boot.
    const loading = cssRule(".viewer-loading");

    expect(loading).toMatch(/display:\s*grid/);
    expect(loading).toMatch(/place-items:\s*center/);
    expect(appSource).toContain('className="viewer-shell viewer-loading"');
    expect(appSource).toContain('<span className="viewer-import-spinner" aria-hidden="true" />');
    expect(appSource).toContain('<strong>Preparing the 3D view…</strong>');
    // The spinner it reuses already opts out of animation under reduced motion.
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.viewer-import-spinner \{\s*animation:\s*none/);
  });

  test("makes accent-filled buttons legible when focused and when disabled", () => {
    // The global ring is --color-accent one pixel outside the element, which on an
    // accent-FILLED button is the fill colour against itself — it read as the button
    // growing rather than as focus.
    const primaryFocus = cssRule(".primary:focus-visible");
    expect(primaryFocus).toMatch(/outline-color:\s*var\(--color-text\)/);
    expect(primaryFocus).toMatch(/outline-offset:\s*2px/);

    // A dimmed accent still dominates a panel footer and reads as "loading" rather than
    // "unavailable", so a disabled primary drops to the neutral surface instead.
    const primaryDisabled = cssRule(".primary:disabled");
    expect(primaryDisabled).toMatch(/background:\s*var\(--color-surface-2\)/);
    expect(primaryDisabled).toMatch(/color:\s*var\(--color-text-muted\)/);
    expect(primaryDisabled).toMatch(/opacity:\s*1/);
    // The generic rule stays, for every button that is not accent-filled.
    expect(cssRule("button:disabled")).toMatch(/opacity:\s*0\.45/);
  });

  test("keeps the light theme from inheriting dark-theme ink", () => {
    // body resolves var(--color-text) in :root scope — against the DARK value — and that
    // computed color inherits straight past .theme-light. .app-shell must re-declare it in
    // the themed scope or every descendant without its own color paints dark ink on light.
    expect(cssRule(".app-shell")).toMatch(/color:\s*var\(--color-text\)/);
  });

  test("anchors small text to the scale instead of the browser default", () => {
    // There is zero relative font sizing in this stylesheet, which made the UA's
    // `small { font-size: smaller }` provably the only source of the app's sub-11px text:
    // the legend labels at 9.58px and the colour-scale range line at 10.83px — a measured
    // value rendering smaller than its own caption.
    expect(tokens).toMatch(/\bsmall \{[^}]*font-size:\s*var\(--fs-xs\)/);
    // Unstyled headings otherwise render at the UA's bold 700 and em-based sizes, which is
    // where the off-token weights came from.
    expect(tokens).toMatch(/h1, h2, h3, h4, h5, h6 \{[^}]*font-weight:\s*var\(--fw-medium\)/);
    expect(tokens).toMatch(/h1, h2, h3, h4, h5, h6 \{[^}]*font-size:\s*inherit/);
    // `strong` is deliberately NOT reset: 17 rules already set --fw-medium on it, which is
    // evidence the codebase treats bold-vs-medium as a per-component choice.
    expect(tokens).not.toMatch(/\bstrong,?\s*b?\s*\{[^}]*font-weight/);
  });

  test("gives result figures the one display level in the app", () => {
    // --fs-xl was defined and used zero times, so the largest type in the workspace was
    // 16px and the number a user ran the solve for rendered at the same size and weight as
    // the solver-runner string beside it.
    const headline = cssRule(".result-headline-item strong");
    expect(headline).toMatch(/font-size:\s*var\(--fs-xl\)/);
    expect(headline).toMatch(/font-family:\s*var\(--font-mono\)/);
    expect(headline).toMatch(/overflow-wrap:\s*anywhere/);

    // Two-up, and one column in the narrow tier: at ~130px a value splits from its unit.
    expect(cssRule(".result-headline")).toMatch(/grid-template-columns:\s*repeat\(2/);
    const narrowTier = css.match(/@media \(max-width: 640px\) \{(?<body>[\s\S]*?)\n\}/)?.groups?.body ?? "";
    expect(narrowTier).toMatch(/\.result-headline \{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
  });

  test("sizes every control from the control-height tier", () => {
    // Seven literal heights (24/26/28/30/32/34/44px) were in use against three tokens,
    // so neighbouring controls drifted: the top bar alone ran 24, 28, 32 and 34px.
    const controls: Array<[string, "min-height" | "height" | "width"]> = [
      [".brand-button", "min-height"], [".breadcrumb-button", "min-height"], [".breadcrumb-input", "min-height"],
      [".icon-button", "height"], [".icon-button", "width"], [".topbar-action", "min-height"],
      [".storage-status-button", "min-height"], [".storage-recovery-close", "height"], [".shortcut-popover-close", "height"],
      [".step-nav-step", "min-height"],
      [".tooltip-trigger", "height"], [".segmented button", "min-height"], [".text-button", "min-height"],
      [".remove-glyph", "height"], [".status-tabs button", "min-height"], [".status-link", "min-height"],
      [".log-copy-button,\n.log-clear-button", "min-height"], [".viewer-toolbar button,\n.viewer-toolbar-icon", "min-height"],
      [".start-action", "min-height"]
    ];
    for (const [selector, property] of controls) {
      expect(baseRule(selector), `${selector} ${property}`).toMatch(new RegExp(`(?:^|\\s)${property}:\\s*var\\(--control-h-(sm|md|lg|xl|touch)\\);`));
    }
    const primaryGroup = css.match(/\.primary,\n\.secondary,\n\.outline-action \{[^}]*\}/)?.[0] ?? "";
    expect(primaryGroup).toMatch(/min-height:\s*var\(--control-h-lg\)/);
    expect(tokens).toMatch(/input, select, textarea \{[^}]*height:\s*var\(--control-h-md\)/);
  });

  test("keeps a component tier between the primitives and the components", () => {
    // tokens.css had primitives and app.css had components with nothing in between, so
    // every rule re-derived its own box and the UI could express value but not rank.
    for (const name of ["--sp-15", "--sp-25", "--control-h-sm", "--control-h-md", "--control-h-lg", "--control-h-xl", "--control-h-touch",
      "--card-pad", "--card-pad-tight", "--card-radius", "--gap-block", "--gap-section",
      "--fw-semibold", "--lh-snug"]) {
      expect(tokens, `missing component token ${name}`).toMatch(new RegExp(`${name}:\\s*[^;]+;`));
    }

    // Spacing is expressed through the scale, not re-typed. A handful of orphan values
    // (5/7/9/11px and friends) are deliberately left alone rather than rounded onto it.
    const spacingLiterals = [...css.matchAll(/^\s*(?:padding|margin|gap|row-gap|column-gap)(?:-(?:top|right|bottom|left))?:\s*([^;]+);/gm)]
      .flatMap((match) => (match[1] ?? "").split(/\s+/))
      .filter((value) => /^(4|6|8|10|12|16|24|32)px$/.test(value));
    expect(spacingLiterals).toEqual([]);

    expect(css).not.toMatch(/font-weight:\s*600;/);
    expect(css).not.toMatch(/line-height:\s*1\.(35|45);/);

    // Zero-use tokens are gone; --radius-pill is NOT dead (one real consumer) and is 10px,
    // so the 999px pills must keep their literal or they visibly square off.
    expect(tokens).not.toContain("--sp-7:");
    expect(tokens).not.toContain("--log-drawer-h:");
    expect(css).toMatch(/border-radius:\s*999px/);
  });

  test("keeps one eyebrow recipe and one card recipe rather than a copy per component", () => {
    // The mono/mini/tracked/uppercase eyebrow was retyped across twelve rules. It lives in
    // one grouped rule now; each component still owns its own colour and layout, and every
    // class name is unchanged because the assertions here look selectors up literally.
    const eyebrowCopies = [...css.matchAll(/letter-spacing:\s*var\(--ls-eyebrow\);/g)].length;
    expect(eyebrowCopies).toBeLessThanOrEqual(4);

    // .section-title used to be declared twice: once beside .panel-eyebrow and again in
    // .editable-list h3, which re-declared all five properties at equal specificity later
    // in the file, so the first was dead.
    expect(css).not.toMatch(/\.panel-eyebrow,\n\.section-title \{/);

    // Card interiors resolve through the shared tokens.
    for (const selector of [".result-probe-list", ".result-scale-controls",
      ".placement-chip", ".load-combination-row", ".shortcut-toggle"]) {
      expect(cssRule(selector), selector).toMatch(/padding:\s*var\(--card-pad\)/);
    }
    // --card-radius resolves to the primitive rather than repeating its value.
    expect(tokens).toMatch(/--card-radius:\s*var\(--radius-md\)/);
  });

  test("separates the section boundary from the block gap enough to group", () => {
    // 22px above a 14px block gap is a 1.57x ratio — too close for space to group anything,
    // which is why every section also needed a rule under it. --gap-section makes it 2.0x.
    // Identified by its border, not by name: cssRule() substring-matches, so
    // ".section-title" resolves to `.result-probe-list-header .section-title` (margin: 0),
    // and there is a second standalone rule carrying the shared type treatment.
    const sectionBoundary = css.match(/^\.section-title \{[^}]*border-bottom[^}]*\}/m)?.[0] ?? "";
    expect(sectionBoundary).toMatch(/margin:\s*var\(--gap-section\)/);
    expect(tokens).toMatch(/--gap-section:\s*28px/);
    // Not achieved by shrinking the block gap: .field carries it and sits on every form
    // field on all seven steps, so retuning it is a global reflow rather than a panel change.
    expect(cssRule(".field")).toMatch(/margin:\s*0 0 14px/);

    // .info-row is the app's most-repeated data atom (64 instances). At 8px padding plus a
    // 19.5px line plus a rule it was ~36.5px per row while the chrome around it was
    // tool-tight. The font size is deliberately untouched.
    const infoRow = cssRule(".info-row");
    expect(infoRow).toMatch(/padding:\s*var\(--sp-1\) 0/);
    expect(infoRow).toMatch(/line-height:\s*var\(--lh-tight\)/);
    expect(infoRow).not.toMatch(/font-size/);
  });

  test("makes setting help hoverable, dismissible and bounded", () => {
    // WCAG 1.4.13. The panel portals ~8px from the trigger, so moving toward it left the
    // trigger and closed the tooltip — and the base rule's pointer-events: none meant it
    // could not have been hovered even if it had stayed open.
    expect(cssRule(".field-tooltip--floating")).toMatch(/pointer-events:\s*auto/);
    // Bodies run to 848 characters in a box that had no max-height and no overflow.
    const tooltip = cssRule(".field-tooltip");
    expect(tooltip).toMatch(/max-height:\s*min\(/);
    expect(tooltip).toMatch(/overflow-y:\s*auto/);
    // It toggles on click, so it is a control: pointer cursor at the 24px minimum target.
    const trigger = cssRule(".tooltip-trigger");
    expect(trigger).toMatch(/cursor:\s*pointer/);
    expect(trigger).toMatch(/width:\s*var\(--control-h-sm\)/);

    // The grace period spans the gap, and Escape dismisses.
    expect(rightPanel).toMatch(/TOOLTIP_CLOSE_DELAY_MS = \d+/);
    expect(rightPanel).toContain("onMouseEnter={cancelClose}");
    expect(rightPanel).toContain('if (event.key !== "Escape") return;');
    // describedby stops pointing at a node that is not in the document.
    expect(rightPanel).toContain("aria-describedby={isTooltipOpen ? tooltipId : undefined}");
  });

  test("makes the settings tips drawer readable", () => {
    // min-height pinned every grid row to 96px while the guide bodies run 250-400px, so
    // all 43 cards overflowed and painted over each other. Cards size to their content.
    expect(cssRule(".tip-card")).not.toMatch(/min-height/);
    expect(cssRule(".tips-grid")).toMatch(/overflow:\s*auto/);
    // Two rows, not three: the drawer used to repeat the top bar's Keys popover verbatim.
    expect(cssRule(".tips-content")).toMatch(/grid-template-rows:\s*auto minmax\(0, 1fr\)/);
    expect(bottomPanel).not.toContain("<KeyboardShortcutGuide />");
    // 43 guides is more than anyone scans.
    expect(bottomPanel).toContain('className="tips-filter"');
    expect(bottomPanel).toContain("matchingTipIds");
    // And the card ground is themed rather than a fixed dark tint.
    expect(cssRule(".tip-card")).toMatch(/background:\s*color-mix/);
  });

  test("themes the in-canvas scene labels", () => {
    // These are drawn into the WebGL canvas, so no DOM contrast check can reach them —
    // which is how a palette built entirely for the dark viewport survived. Measured on the
    // light ground the load callout ran about 1.7:1; the light entries clear 8:1.
    expect(cadViewer).toContain("const SceneThemeContext = createContext<ThemeMode>");
    expect(cadViewer).toContain("<SceneThemeContext.Provider value={props.themeMode}>");
    expect(cadViewer).toMatch(/function sceneLabelColors\(tone: SceneLabelTone, themeMode: ThemeMode/);
    expect(cadViewer).toMatch(/const themeMode = useContext\(SceneThemeContext\);\n\s*const colors = sceneLabelColors\(tone, themeMode\);/);
    expect(cadViewer).toContain('sceneLabelColors("dimension", useContext(SceneThemeContext))');
    // Every tone carries both roles, so no tone can silently fall back to dark-only.
    const palette = cadViewer.match(/const SCENE_LABEL_PALETTE[\s\S]*?\n\};/)?.[0] ?? "";
    for (const tone of ["max", "mid", "min", "load", "active-load", "payload-mass", "dimension", "print", "support", "default"]) {
      expect(palette, `missing tone ${tone}`).toMatch(new RegExp(`"?${tone}"?:\\s*\\{ dark:.*light:`));
    }
    // NOT seeded from the document root: theme-light lives on the .app-shell div, so the
    // root always reports the dark tokens.
    expect(cadViewer).not.toMatch(/getComputedStyle\(document\.documentElement\)/);
  });

  test("keeps the CSS ramp tokens in step with the one TypeScript definition", () => {
    // The ramp is hand-maintained in four places in three formats. The three TypeScript
    // consumers import STRESS_RAMP; CSS cannot, so this is the guard that stops tokens.css
    // drifting and splitting what a colour means between the screen and the PDF.
    STRESS_RAMP.forEach((hex, index) => {
      expect(tokens, `--color-ramp-${index} should be ${hex}`).toMatch(
        new RegExp(`--color-ramp-${index}:\\s*${hex};`, "i"),
      );
    });
    // And no sixth stop has appeared in CSS without one in the source.
    const cssStops = [...tokens.matchAll(/--color-ramp-(\d+):/g)].map((match) => Number(match[1]));
    expect(Math.max(...cssStops) + 1).toBe(STRESS_RAMP.length);
  });

  test("resolves every custom property it references", () => {
    // An undefined custom property invalidates its whole declaration at computed-value
    // time, so `padding: var(--typo) 6px` silently becomes `padding: 0` — a class of bug
    // the literal-declaration assertions above are structurally blind to.
    // Only properties written by component code at runtime may go unresolved here.
    const runtimeAssigned = new Set(["--analysis-legend-scale", "--playback-peak-position"]);
    const names = (source: string, pattern: RegExp) =>
      [...source.matchAll(pattern)].flatMap((match) => (match[1] ? [match[1]] : []));
    const declared = new Set([
      ...names(css, /(--[A-Za-z0-9-]+)\s*:/g),
      ...names(tokens, /(--[A-Za-z0-9-]+)\s*:/g),
    ]);
    const unresolved = [...new Set(names(css, /var\(\s*(--[A-Za-z0-9-]+)/g))]
      .filter((name) => !declared.has(name) && !runtimeAssigned.has(name))
      .sort();

    expect(unresolved).toEqual([]);
  });

  test("sets the side panel one type step above the chrome, in sentence case", () => {
    // Plan 035 increment 0: the panel reads at 14px while the top bar, status bar and
    // viewer overlays stay at 13px. The panel remaps the scale rather than retyping rules.
    expect(tokens).toMatch(/--fs-base:\s*13px;/);
    expect(tokens).toMatch(/--panel-fs-base:\s*14px;/);
    expect(tokens).toMatch(/--panel-fs-mini:\s*11px;/);
    const sidePanel = baseRule(".side-panel");
    for (const step of ["mini", "xs", "sm", "base"]) {
      expect(sidePanel, step).toMatch(new RegExp(`--fs-${step}:\\s*var\\(--panel-fs-${step}\\);`));
    }
    // Inherited font-size is computed at body, so the panel must restate it.
    expect(sidePanel).toMatch(/font-size:\s*var\(--fs-base\);/);
    // Button labels stay at 13px so the two-up view grid and Back/Next fit one line.
    expect(baseRule(":where(.side-panel) button")).toMatch(/font-size:\s*var\(--fs-sm\);/);

    // No uppercase tracked eyebrows inside the panel; the chrome keeps them.
    const eyebrowGroup = css.replace(/\/\*[\s\S]*?\*\//g, "").match(/^[^{}]*\{\s*font-family:\s*var\(--font-mono\);\s*font-size:\s*var\(--fs-mini\);\s*letter-spacing:\s*var\(--ls-eyebrow\);\s*text-transform:\s*uppercase;\s*\}/m)?.[0] ?? "";
    expect(eyebrowGroup).toContain(".app-crash-eyebrow");
    for (const selector of [".panel-eyebrow", ".section-title", ".editable-list h3"]) {
      expect(eyebrowGroup, selector).not.toContain(selector);
    }
    expect(baseRule(".result-headline-item span")).not.toMatch(/text-transform/);

    // The step navigation is the panel's primary action and gets the touch-size floor.
    expect(baseRule(".workflow-nav button")).toMatch(/min-height:\s*var\(--control-h-touch\);/);
  });
});
