// Measures the interface in the browser: targets, overlaps, contrast and focus rings on the start page,
// in the workspace, at a face, at a result and in what opens over them. Part of verify-project-results-browser.mjs;
// alone: node scripts/verify-project-results-browser.mjs --layout-only

const SIZES = {
  desktop: { width: 1440, height: 900, touch: false },
  tablet: { width: 1024, height: 768, touch: false },
  phone: { width: 390, height: 844, touch: true },
  "low window": { width: 700, height: 560, touch: false },
  "lying phone": { width: 844, height: 390, touch: true },
  "small lying phone": { width: 667, height: 375, touch: true },
  "small phone": { width: 360, height: 640, touch: true }
};
const USUAL_SIZES = ["desktop", "tablet", "phone"];

/**
 * What is wrong today and has to stay for now, such as { kind: "small target", in: ["phone result"], what: ".tooltip-trigger" }.
 * An entry that no longer matches in one of its views fails like a new fault, so it goes when its fault goes.
 */
const KNOWN_FAULTS = [];

/** Runs in the page. Returns the faults in `layer`, or in the whole page without one, each with the entries of `known` that name it. */
function measure({ layer, minTarget, known }) {
  const root = layer ? document.querySelector(layer) : document.body;
  const faults = [];
  const { clientWidth: windowWidth, clientHeight: windowHeight } = document.documentElement;
  const box = (element) => element.getBoundingClientRect();
  const style = (element) => getComputedStyle(element);
  const withParents = (element) => { const list = []; for (let at = element; at; at = at.parentElement) list.push(at); return list; };
  const nameOf = (element) => {
    const text = (element.getAttribute("aria-label") ?? element.innerText ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
    return `${element.tagName.toLowerCase()}${[...element.classList].map((name) => `.${name}`).join("")} "${text}"`;
  };
  const report = (kind, element, detail) => faults.push({
    text: `${kind}: ${nameOf(element)}, ${detail}`,
    known: known.flatMap((entry, index) => (entry.kind === kind && element.matches(entry.what) ? index : []))
  });
  const isShown = (element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !element.closest(".visually-hidden") && box(element).width > 1;

  // A transition, however short, would give the old colour right after the theme or the focus changes.
  const still = document.head.appendChild(document.createElement("style"));
  still.textContent = ":root * { transition: none !important; }";

  const scrolledBefore = [...document.querySelectorAll("*")].filter((element) => element.scrollTop || element.scrollLeft).map((element) => [element, element.scrollLeft, element.scrollTop]);
  const scrollBack = () => {
    for (const element of document.querySelectorAll("*")) if (element.scrollTop || element.scrollLeft) element.scrollTo({ left: 0, top: 0, behavior: "instant" });
    for (const [element, left, top] of scrolledBefore) element.scrollTo({ left, top, behavior: "instant" });
  };

  /** What the window and the clipping parents leave of a box in `inside`. */
  function visiblePart(inside, { left, top, right, bottom }) {
    const clip = (by) => { left = Math.max(left, by.left); top = Math.max(top, by.top); right = Math.min(right, by.right); bottom = Math.min(bottom, by.bottom); };
    clip({ left: 0, top: 0, right: windowWidth, bottom: windowHeight });
    for (const parent of withParents(inside)) {
      if (style(parent).overflow !== "visible") clip(box(parent));
      if (style(parent).position === "fixed") break;
    }
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  }

  const controls = [...root.querySelectorAll("button, a[href], input, select, textarea, summary, [role=button], [role=treeitem], [role=slider], [role=separator][tabindex]")]
    // The skip link is above the window until it has the focus.
    .filter((control) => isShown(control) && !control.matches(".skip-link"));

  for (const control of controls) {
    // The label of a tick belongs to its target.
    const target = (control.matches("[type=checkbox], [type=radio]") && control.closest("label")) || control;
    const { width, height } = box(target);
    const find = () => {
      const part = visiblePart(target.parentElement, box(target));
      const [x, y] = [(part.left + part.right) / 2, (part.top + part.bottom) / 2];
      const isWhole = part.width > width - 2 && part.height > Math.min(height, windowHeight) - 2;
      return { x, y, isWhole, top: document.elementFromPoint(x, y) };
    };
    let at = find();
    let hasScrolled = false;
    if (!at.isWhole || !target.contains(at.top)) {
      // A cell knows how much of its table stays in view over it.
      (target.closest("th, td") ?? target).scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      at = find();
      // A script can scroll what a hand cannot.
      if (withParents(control).some((parent) => style(parent).overflow === "hidden" && (parent.scrollTop || parent.scrollLeft))) at.isWhole = false;
      hasScrolled = true;
    }
    if (!at.isWhole) report("cut", control, "and no scrolling brings it into sight");
    else if (!target.contains(at.top)) report("covered", control, `by ${at.top && nameOf(at.top)}`);
    else if (!control.matches("p :is(a, button)")) {
      // The area that takes the click can be larger than the box.
      const reaches = (across, down) => [-1, 1].every((side) => target.contains(document.elementFromPoint(at.x + side * across, at.y + side * down)));
      // An edge that is dragged is as wide as its pane. A label can stand at the edge of the view, which cuts a part of its reach.
      const least = Math.min(minTarget, control.matches("[role=separator]") ? 24 : control.matches(".view-label") ? 30 : Infinity);
      const half = least / 2 - 1;
      if ((width < least - 0.5 && !reaches(half, 0)) || (height < least - 0.5 && !reaches(0, half))) report("small target", control, `${Math.round(width)}x${Math.round(height)}`);
    }
    if (hasScrolled) scrollBack();
  }

  if (layer) {
    const { left, top, right, bottom, width, height } = box(root);
    if (left < 0 || top < 0 || right > windowWidth || bottom > windowHeight) report("outside the window", root, [left, top, right, bottom].map(Math.round).join(" "));
    for (const across of [0.02, 0.5, 0.98]) for (const down of [0.02, 0.5, 0.98]) {
      const hit = document.elementFromPoint(left + width * across, top + height * down);
      if (!root.contains(hit)) report("covered", root, `by ${hit && nameOf(hit)}`);
    }
  }
  const page = document.scrollingElement;
  if (page.scrollWidth > windowWidth) report("page scrolls", page, `sideways, ${page.scrollWidth} in ${windowWidth}`);
  const workspace = document.querySelector(".app-shell");
  if (workspace && workspace.scrollHeight > workspace.clientHeight + 1) report("page scrolls", workspace, `${workspace.scrollHeight} in ${workspace.clientHeight}`);

  /** Why a line of text cannot be read whole, where a parent cuts it that does not scroll. */
  function cutBy(inside, line) {
    for (const parent of withParents(inside)) {
      const { overflowX, overflowY, textOverflow, position } = style(parent);
      if (/auto|scroll/.test(overflowX + overflowY)) return null;
      if (overflowX !== "visible") {
        const by = box(parent);
        const [across, down] = [Math.min(line.right, by.right) - Math.max(line.left, by.left), Math.min(line.bottom, by.bottom) - Math.max(line.top, by.top)];
        // A line that is hidden whole is meant to be: it belongs to what is closed, or is past the last line of a clamp.
        if (across > 1 && down > 1) {
          if (down < line.height * 0.8) return `${Math.round(down)} of ${Math.round(line.height)} px of its height`;
          if (across < line.width - 2 && textOverflow !== "ellipsis") return `${Math.round(across)} of ${Math.round(line.width)} px of its width`;
        }
      }
      if (position === "fixed") return null;
    }
    return null;
  }
  const part = !layer && document.querySelector(".viewer-canvas");
  if (part && box(part).height < 100) report("low view", part, `${Math.round(box(part).height)} px`);
  // Only the table of the load cases is as wide as its cases.
  const table = document.querySelector(".sheet-body");
  if (table && !table.querySelector(".cases-table") && table.scrollWidth > table.clientWidth) report("sheet scrolls", table, `sideways, ${table.scrollWidth} in ${table.clientWidth}`);
  const projectName = root.querySelector(".project-button-text > span");
  if (projectName && projectName.scrollWidth > projectName.clientWidth) report("text cut", projectName, `${projectName.clientWidth} of ${projectName.scrollWidth} px of its width`);

  const texts = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const element = walker.currentNode.parentElement;
    if (!walker.currentNode.data.trim() || !isShown(element) || element.closest("option, script, style")) continue;
    const range = document.createRange();
    range.selectNodeContents(walker.currentNode);
    const rects = [...range.getClientRects()].filter(({ width }) => width > 1);
    const cut = rects.reduce((found, line) => found ?? cutBy(element, line), null);
    if (cut) report("text cut", element, `shows ${cut}`);
    const lines = rects.map((line) => visiblePart(element, line)).filter(({ width, height }) => width > 1 && height > 1);
    texts.push({ words: walker.currentNode.data, element, lines, font: style(element).fontSize + style(element).fontWeight });
  }
  for (const [index, first] of texts.entries()) for (const second of texts.slice(index + 1)) {
    if (first.element === second.element) continue;
    // Two texts of one font can be the halves of a word.
    const isRunOn = first.font !== second.font && /[\p{L}\p{N}]$/u.test(first.words) && /^[\p{L}\p{N}]/u.test(second.words);
    const [over, after] = [[], []];
    for (const a of first.lines) for (const b of second.lines) {
      const across = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const down = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (across > 3 && down > 4) over.push(b);
      else if (isRunOn && Math.abs(b.left - a.right) < 1.5 && down > Math.min(a.height, b.height) / 2) after.push(b);
    }
    if (over.length) report("text over text", second.element, `over ${nameOf(first.element)}`);
    if (after.length) report("text without a gap", second.element, `after ${nameOf(first.element)}`);
  }

  // Only the names of keys are smaller, and a phone zooms in on a field with less than 16 px.
  const sizeOf = (element) => Number.parseFloat(style(element).fontSize);
  for (const { element } of texts) if (sizeOf(element) < 13 && !element.matches("kbd")) report("small text", element, style(element).fontSize);
  if (minTarget === 40) for (const field of root.querySelectorAll("input, select, textarea")) if (isShown(field) && sizeOf(field) < 16) report("small text", field, style(field).fontSize);

  const pixel = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
  const colours = new Map();
  const rgba = (colour) => {
    if (!colours.has(colour)) {
      pixel.clearRect(0, 0, 1, 1);
      pixel.fillStyle = colour;
      pixel.fillRect(0, 0, 1, 1);
      const [red, green, blue, alpha] = pixel.getImageData(0, 0, 1, 1).data;
      colours.set(colour, [red, green, blue, alpha / 255]);
    }
    return colours.get(colour);
  };
  const lay = (over, under, opacity = 1) => under.map((value, index) => value + (over[index] - value) * over[3] * opacity);
  const ground = (element) => withParents(element).reverse().reduce((under, parent) => lay(rgba(style(parent).backgroundColor), under), [255, 255, 255]);
  const luminance = (colour) => {
    const [red, green, blue] = colour.map((value) => (value <= 10 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);

  const themed = document.querySelector(".theme-dark, .theme-light");
  const themeBefore = themed.className;
  for (const theme of ["dark", "light"]) {
    themed.className = themeBefore.replace(/theme-(dark|light)/, `theme-${theme}`);
    for (const { element } of texts) {
      // The labels in the view get their colour from the app, not from the class.
      if (element.closest(":disabled, [aria-disabled=true]") || (themed.className !== themeBefore && element.closest(".view-label"))) continue;
      const opacity = withParents(element).reduce((product, parent) => product * style(parent).opacity, 1);
      const under = ground(element);
      const ratio = contrast(lay(rgba(style(element).color), under, opacity), under);
      if (ratio < 4.5) report("pale text", element, `${ratio.toFixed(2)} in the ${theme} theme`);
    }
  }
  themed.className = themeBefore;

  const focusedBefore = document.activeElement;
  const look = (element) => withParents(element).slice(0, 4).map((parent) => { const { outline, boxShadow, borderColor } = style(parent); return outline + boxShadow + borderColor; }).join();
  for (const control of controls) {
    // The ring of a slider is on its thumb, whose style a script cannot read.
    if (control.matches(":disabled, [type=range]")) continue;
    document.activeElement.blur();
    const lookBefore = look(control);
    control.focus();
    if (document.activeElement !== control) continue;
    if (!control.matches(":focus-visible")) throw new Error("Chrome does not take this focus for one from the keyboard");
    const { outlineStyle, outlineColor, outlineWidth, outlineOffset } = style(control);
    if (look(control) === lookBefore) report("no focus ring", control, "nothing changes");
    else if (outlineStyle !== "none") {
      const out = parseFloat(outlineOffset) + parseFloat(outlineWidth);
      const { left, top, right, bottom } = box(control);
      const ring = { left: left - out, top: top - out, right: right + out, bottom: bottom + out };
      const seen = visiblePart(control.parentElement, ring);
      const cut = Object.keys(ring).filter((side) => Math.abs(seen[side] - ring[side]) >= 1);
      if (cut.length > 1) report("focus ring cut", control, cut.join(" and "));
      const under = ground(out > 0 ? control.parentElement : control);
      if (contrast(lay(rgba(outlineColor), under), under) < 3) report("pale focus ring", control, outlineColor);
    }
  }
  document.activeElement.blur();
  focusedBefore.focus({ preventScroll: true });
  scrollBack();
  still.remove();
  return faults;
}

/** Runs in the page: a bracket before and after a run. Under a constant load it has two load cases. */
async function solveBracket(type) {
  const api = await import("/src/lib/api.ts");
  const { buildLocalProjectFile } = await import("/src/projectFile.ts");
  const { project, displayModel } = await api.loadSampleProject("bracket", type);
  const [study] = project.studies;
  const [load] = study.loads;
  if (type === "static_stress") {
    study.loads.push({ ...load, id: "load-half", parameters: { ...load.parameters, value: load.parameters.value / 2 } });
    study.loadCases = [{ id: "case-full", name: "Full load", enabled: true, loadIds: [load.id] }, { id: "case-half", name: "Half load", enabled: true, loadIds: ["load-half"] }];
  } else {
    // Three moments: the page keeps a project of up to 5 MB.
    study.solverSettings.outputInterval = study.solverSettings.endTime / 2;
  }
  const now = new Date().toISOString();
  const setup = buildLocalProjectFile(project, displayModel, now);
  const { study: meshed } = await api.generateMesh(study.id, "coarse", study, displayModel);
  const { run } = await api.runSimulation(study.id, meshed, displayModel);
  await new Promise((resolve, reject) => {
    const stream = api.subscribeToRun(run.id, (event) => {
      if (event.type === "error" || event.type === "cancelled") reject(new Error(event.message));
      if (event.type !== "complete") return;
      stream.close();
      resolve();
    });
  });
  const results = { ...await api.getResults(run.id), completedRunId: run.id };
  return { setup, solved: buildLocalProjectFile({ ...project, studies: [{ ...meshed, runs: [{ ...run, status: "complete" }] }] }, displayModel, now, results) };
}

/** Runs in the page. */
function press(selector) {
  const control = document.querySelector(selector);
  if (!control || control.disabled) return false;
  // Nobody presses what is not in sight, and a menu opens beside its button.
  control.scrollIntoView({ block: "nearest", behavior: "instant" });
  control.click();
  return true;
}

/** The arguments are functions of verify-project-results-browser.mjs, which has just opened the start page. */
export async function checkLayout({ cdp, callInPage, waitFor, restore }) {
  const problems = [];
  const shown = (selector) => waitFor(`${selector} to show`, () => callInPage(cdp, (selector) => Boolean(document.querySelector(selector)?.checkVisibility()), selector));
  const pressed = (selector) => waitFor(`${selector} to press`, () => callInPage(cdp, press, selector));

  async function setSize(size) {
    const { width, height, touch } = SIZES[size];
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: touch });
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: touch });
    await waitFor(`the size of a ${size}`, () => callInPage(cdp, (width, touch) => document.documentElement.clientWidth === width && matchMedia("(pointer: coarse)").matches === touch, width, touch));
  }

  /** What is not as listed in one view. What still loads or moves gets time: only what stays is a problem. */
  async function problemsOf(view, layer, minTarget) {
    let last;
    let since = 0;
    return waitFor(`${view} to come to rest`, async () => {
      // After a key, Chrome shows the focus ring also where a script sets the focus.
      for (const type of ["rawKeyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "F13", code: "F13", windowsVirtualKeyCode: 124 });
      const faults = await callInPage(cdp, measure, { layer, minTarget, known: KNOWN_FAULTS.map((entry) => (entry.in.includes(view) ? entry : { kind: null })) });
      const found = [
        ...faults.filter(({ known }) => !known.length).map(({ text }) => `${view}: ${text}`),
        ...KNOWN_FAULTS.filter((entry, index) => entry.in.includes(view) && !faults.some(({ known }) => known.includes(index)))
          .map(({ kind, what }) => `${view}: no "${kind}" at ${what} any more. Take it off KNOWN_FAULTS in layout-check.mjs.`)
      ];
      const reading = JSON.stringify(faults);
      if (reading !== last) [last, since] = [reading, Date.now()];
      else if (!found.length || Date.now() - since > 3_000) return found;
      return null;
    }, 30_000, 100);
  }

  /** A click or a tap on the upright of the bracket, right of the middle and over it. */
  async function pickFace(isTouch) {
    const [x, y] = await callInPage(cdp, () => {
      const { left, top, width, height } = document.querySelector(".viewer-canvas").getBoundingClientRect();
      return [left + width / 2 + height * 0.13, top + height * 0.3];
    });
    if (isTouch) return tapAt(x, y);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await cdp.send("Input.dispatchMouseEvent", { type, x, y, ...(type === "mouseMoved" ? {} : { button: "left", clickCount: 1 }) });
  }

  /** What a click on the part does and meets, for a card that does not open. */
  async function reportPick(isTouch) {
    await callInPage(cdp, () => {
      window.__pick = [];
      for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "click"]) {
        window.addEventListener(type, (event) => window.__pick.push(`${type} ${event.pointerType} ${event.clientX},${event.clientY} on ${event.target.tagName}.${event.target.className}`), true);
      }
    });
    await pickFace(isTouch);
    return callInPage(cdp, async () => {
      await new Promise((resolve) => { setTimeout(resolve, 500); });
      const canvas = document.querySelector(".viewer-canvas canvas");
      const { left, top, width, height } = canvas.getBoundingClientRect();
      const source = await (await fetch("/src/components/viewer/annotations/marks.tsx")).text();
      const { _roots } = await import(source.match(/"([^"]*react-three_fiber[^"]*)"/)[1]);
      const state = _roots.get(canvas)?.store.getState();
      let ray;
      if (state) {
        const { camera, raycaster, pointer, size, internal } = state;
        raycaster.setFromCamera(pointer.clone().set((width / 2 + height * 0.13) / width * 2 - 1, 1 - 0.3 * 2), camera);
        ray = {
          size: [size.width, size.height],
          camera: [camera.type, camera.position.toArray(), camera.zoom, camera.projectionMatrix.elements.map((value) => Number(value.toFixed(4)))],
          objects: internal.interaction.length,
          met: raycaster.intersectObjects(internal.interaction, true).slice(0, 4).map(({ object, distance, faceIndex }) => [object.type, object.name, object.geometry?.type, distance, faceIndex])
        };
      }
      return JSON.stringify({
        events: window.__pick,
        canvas: { left, top, width, height, drawn: [canvas.width, canvas.height], isLost: canvas.getContext("webgl2")?.isContextLost() },
        ray,
        card: document.querySelector(".face-card")?.outerHTML.slice(0, 400),
        labels: [...document.querySelectorAll(".view-label")].map((label) => [label.className, label.style.cssText, label.textContent]),
        browser: navigator.userAgent
      });
    });
  }

  const openFaceCard = (selector, isTouch) => waitFor("the card of a face", async () => {
    if (await callInPage(cdp, (selector) => Boolean(document.querySelector(selector)), selector)) return true;
    await pickFace(isTouch);
    return false;
  }).catch(async (error) => {
    console.error("A click on the part:", await reportPick(isTouch).catch(String));
    throw error;
  });

  async function tapAt(x, y) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }

  const escape = async () => {
    for (const type of ["rawKeyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  };

  /** A wide window has the settings under the name of the project, and what else is asked for at their foot. */
  const isWide = () => callInPage(cdp, () => Boolean(document.querySelector(".app-shell.lean")));
  const openSettings = () => waitFor("the settings", () => callInPage(cdp, () => {
    if (document.querySelector(".settings-foot")) return true;
    const back = document.querySelector(".settings-form-head .text-button");
    (back ?? document.querySelector(".work-bar .outline-button")).click();
    return false;
  }));
  const openAllSettings = async () => {
    await openSettings();
    if (!await callInPage(cdp, () => Boolean(document.querySelector(".outline")))) await pressed(".settings-foot [aria-pressed=false]");
    await shown(".outline-tree");
  };
  const openProject = async () => {
    if (await isWide()) await openSettings();
    await pressed("[aria-controls=workspace-project-menu]");
  };
  const openStorage = async () => {
    await openProject();
    await pressed(".project-menu-storage");
  };
  const WIDE = ["desktop", "tablet"];

  async function check(place, { layer = null, open, close, sizes = USUAL_SIZES } = {}) {
    for (const size of sizes) {
      await setSize(size);
      if (open) await open();
      if (layer) await shown(layer);
      problems.push(...await problemsOf(`${size} ${place}`, layer, SIZES[size].touch ? 40 : 24));
      if (close) await (typeof close === "string" ? pressed(close) : close());
    }
    await setSize("desktop");
  }

  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await shown(".sample-rows button");
  await check("start page");

  const { setup, solved } = await callInPage(cdp, solveBracket, "static_stress");
  const ui = { homeRequested: false, logs: [], undoStack: [], redoStack: [] };
  await restore(setup, { ...ui, activeStep: "loads", viewMode: "model" }, ".work-bar");
  await openSettings();
  await pressed("[data-row='step:loads']");
  await pressed(".entry-rows .row-main");
  await shown(".entry-form input");
  await shown(".view-label");
  await check("workspace");
  await check("settings", { sizes: WIDE, open: openSettings });
  await check("all settings", { sizes: WIDE, open: openAllSettings });
  await pressed(".settings-foot [aria-pressed=true]");
  await check("project menu", { layer: ".project-menu-popover", sizes: ["desktop", "phone"], open: openProject, close: "[aria-label='Close project menu']" });
  await check("storage card", { layer: ".storage-recovery-card", sizes: ["desktop", "phone"], open: openStorage, close: "[aria-label='Close project storage']" });

  // Its longest form: a load is open, and there is a face behind the click.
  await openFaceCard(".face-card.placed [aria-label='Behind it']");
  await check("face card", { layer: ".face-card" });
  await check("adding faces", {
    layer: ".face-strip",
    sizes: ["phone"],
    open: async () => {
      await pressed("[aria-label='More for this face']");
      await pressed(".popup-menu [role=menuitem]");
    },
    close: ".face-strip button"
  });

  await openAllSettings();
  await pressed(".outline-header .text-button");
  await check("new study", { layer: ".study-type-dialog", sizes: [...USUAL_SIZES, "small phone"] });
  await pressed("[aria-label='Close new study']");

  await openAllSettings();
  await pressed("[data-row='step:material']");
  await shown(".base-material-selector");
  await check("material panel");
  // The dialog also has to cover the storage card, which stays open.
  await openStorage();
  await check("dialog", {
    layer: ".workflow-modal",
    open: async () => {
      if (await isWide()) {
        await openSettings();
        await pressed("[data-row='step:material']");
      }
      await pressed(".base-material-selector");
    },
    close: ".workflow-modal-footer button"
  });

  await restore(solved, { ...ui, themeMode: "light", activeStep: "results", viewMode: "results", resultMode: "stress", runProgress: 100, completedRunId: solved.results.completedRunId });
  await shown(".view-label");
  await check("result", { sizes: [...USUAL_SIZES, "low window", "small lying phone"] });
  await check("opened answer", { sizes: WIDE, open: () => pressed(".answer-toggle"), close: ".answer-toggle" });
  await check("menu of the bar", { layer: ".popup-menu", sizes: WIDE, open: () => pressed(".work-bar [aria-label^='The part shows']"), close: escape });
  await check("table under the part", {
    sizes: WIDE,
    open: async () => {
      await openSettings();
      await pressed(".settings-tables");
      await pressed(".popup-menu [role=menuitemcheckbox]");
      await shown(".sheet .cases-table");
    },
    close: ".sheet-close"
  });
  const viewMenu = () => pressed(".result-bar-end > .result-bar-menu:last-child");
  await check("view menu", { layer: ".popup-menu", sizes: ["phone"], open: viewMenu, close: ".popup-menu [role=menuitemcheckbox]:last-child" });
  // The menu went with the choice of its last item, the section.
  await check("section", { layer: ".section-controls", sizes: ["phone", "tablet"] });
  await pressed(".section-close");
  await openAllSettings();
  await pressed("[data-row='step:results']");
  const place = (nth) => () => pressed(`.phone-places button:nth-child(${nth})`);
  const openTable = async () => {
    await place(3)();
    // The table loads after its sheet, and opens at the case on the part. Its texts are compared where nothing is under the names.
    await shown(".sheet .cases-table");
    await callInPage(cdp, () => document.querySelector(".sheet-body").scrollTo(0, 0));
  };
  await check("outline", { layer: ".outline-dock", sizes: ["phone"], open: place(1), close: ".phone-places button:nth-child(2)" });
  await check("table", { layer: ".sheet", sizes: ["lying phone", "phone", "small phone"], open: openTable, close: ".phone-places button:nth-child(2)" });
  await check("export menu", { layer: ".popup-menu", open: () => pressed(".panel-footer [aria-haspopup=menu]"), close: escape });

  await pressed(".work-bar [aria-label^='The part shows']");
  await callInPage(cdp, () => [...document.querySelectorAll(".popup-menu button")].find((item) => item.textContent.startsWith("Compare")).click());
  await shown(".answer-strip.comparing");
  await check("comparison", { sizes: ["phone", "small lying phone", ...WIDE], open: async () => { if (!await isWide()) await shown(".compare-table"); } });
  await pressed(".answer-strip.comparing button:last-child");

  // The first load case of a table: no cell may move from under the finger that ends the naming.
  const [study] = setup.project.studies;
  await restore({ ...setup, project: { ...setup.project, studies: [{ ...study, loadCases: undefined }] } }, { ...ui, themeMode: "light", activeStep: "loads", viewMode: "model" }, ".work-bar");
  await setSize("phone");
  await openTable();
  await pressed(".cases-add > button");
  await shown(".rename-field input");
  const cell = ".cases-table tbody td > button[data-cell]:not([data-cell^=size])";
  await callInPage(cdp, (cell) => document.querySelector(cell).closest("td").scrollIntoView({ block: "nearest", inline: "nearest" }), cell);
  await tapAt(...await callInPage(cdp, (cell) => {
    const { left, top, width, height } = document.querySelector(cell).getBoundingClientRect();
    return [left + width / 2, top + height / 4];
  }, cell));
  await shown(".cell-field input");
  await setSize("desktop");

  // The one with the most rows around the part, and the card of a face over it.
  const { solved: dynamic } = await callInPage(cdp, solveBracket, "dynamic_structural");
  await restore(dynamic, { ...ui, themeMode: "light", activeStep: "results", viewMode: "results", resultMode: "stress", runProgress: 100, completedRunId: dynamic.results.completedRunId }, ".play-row");
  await check("face card at a moment", { layer: ".face-card", sizes: ["small lying phone", "small phone"], open: () => openFaceCard(".face-card", true), close: ".face-card-close" });
  await check("moment", { sizes: ["small lying phone", "small phone"] });

  await cdp.send("Emulation.clearDeviceMetricsOverride");
  await cdp.send("Emulation.setEmulatedMedia", { features: [] });
  if (problems.length) throw new Error(`The layout is not as it should be.\n${problems.join("\n")}`);
  console.log(`Layout: start page, workspace, the card of a face, menus, dialogs and a result measured from a small phone to a desktop. Known faults left: ${KNOWN_FAULTS.length}.`);
}
