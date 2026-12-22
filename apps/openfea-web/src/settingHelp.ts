import { SUPPORT_GEOMETRY_POLICY } from "@openfea/core";

export type SettingHelpVisual =
  | "axis"
  | "dimensions"
  | "layers"
  | "load"
  | "mesh"
  | "support"
  | "results";

export type SettingHelpId =
  | "sampleModel"
  | "dimensions"
  | "orientation"
  | "materialLibrary"
  | "bodyMaterials"
  | "manufacturingProcess"
  | "printSettings"
  | "printedPart"
  | "infillDensity"
  | "wallCount"
  | "layerDirection"
  | "supportPlacement"
  | "supportType"
  | "loadPlacement"
  | "loadType"
  | "loadMagnitude"
  | "loadDirection"
  | "loadCases"
  | "meshQuality"
  | "runReadiness"
  | "dynamicStartTime"
  | "dynamicEndTime"
  | "dynamicTimeStep"
  | "dynamicOutputInterval"
  | "dynamicLoadProfile"
  | "resultMode"
  | "deformedShape"
  | "elementEdges"
  | "runHistory"
  | "stressMeasure"
  | "colorScale"
  | "modalModes"
  | "modalMassParticipation"
  | "modePhase"
  | "pinnedProbes"
  | "sectionPlane"
  | "viewTools"
  | "resultFrame"
  | "loadCombinations"
  | "simulationProperties"
  | "assignedMaterial"
  | "modeCount"
  | "sweepRange"
  | "sweepPoints"
  | "dampingRatio"
  | "yielding"
  | "loadSteps"
  | "contactOpening"
  | "contactFriction"
  | "targetSafetyFactor"
  | "safetyFactorBasis";

export interface SettingHelp {
  title: string;
  body: string;
  visual: SettingHelpVisual;
}

export const SETTING_HELP: Record<SettingHelpId, SettingHelp> = {
  stressMeasure: {
    title: "Stress measure",
    body: "Chooses which single number is pulled out of the stress tensor and plotted. Von Mises rolls all six components into one never-negative value and is the standard yield check for ductile metals. σ₁ is the largest (most tensile) principal stress and σ₃ the smallest (most compressive). Use these when sign matters, as with brittle materials, bonded joints, or crack-opening checks. Max shear is (σ₁ − σ₃)/2, the Tresca half-range. Only the measures the loaded run can supply are offered: von Mises whenever the run has any stress field, and σ₁, σ₃, and max shear when the run either stored those fields directly or stored full stress tensors they can be worked out from. σ₁ and σ₃ use a diverging ramp: white sits at the zero crossing when the range spans tension and compression, so a range with no compression in it simply runs white to red.",
    visual: "results"
  },
  colorScale: {
    title: "Color scale range",
    body: "Sets the value range that colors map to. Auto spans the smallest and largest value across every frame of the run for the current measure, so colors stay comparable while you scrub playback. That span is the \"Automatic run range\" readout below, which keeps showing even while Manual is active. Manual pins the range to values you type in the units shown; anything outside clamps to the end colors instead of dropping out, which helps when one sharp corner dominates the plot. The setting is kept per run, variant, and measure, so switching von Mises to σ₁ swaps in that measure's own range. Reset returns to Auto and clears the typed values, but leaves the banding choice alone.",
    visual: "results"
  },
  modalModes: {
    title: "Modes",
    body: "Lists the modes that converged, each with its natural frequency in Hz. Selecting one shows that shape in the viewer. Mode shapes are normalized: every shape is scaled so the largest nodal motion is exactly 1, so the amplitudes and colours show relative motion (where the part moves most and least) and are not physical displacements. Only the frequencies are physical quantities. Scaled residual reports how well each mode satisfies the eigenproblem; smaller is better.",
    visual: "results"
  },
  modalMassParticipation: {
    title: "Effective mass",
    body: "Shows how much of the part's mass each mode moves along global X, Y and Z, as a percent of the total model mass, with a cumulative row for all listed modes. A mode with a large share in a direction responds strongly to shaking or base acceleration in that direction; a common check is that the listed modes together reach about 80-90% in each direction you care about. Mass at supported points never moves, so the cumulative value can only approach the unconstrained mass, not 100%. Values use the same lumped mass the frequency solve used, and are computed on the linear Tet4 model when the solve projected a large quadratic mesh.",
    visual: "results"
  },
  modePhase: {
    title: "Mode phase",
    body: "Sweeps the selected mode shape through one full cycle; the phase readout steps in equal increments from 0 degrees up to just under 360, never reaching it. These frames are generated in the browser by scaling the one solved mode shape by a cosine: the solver returns a single static shape per mode, not a time history. So playback does not run at the mode's real frequency, and the timeline is not physical time. The part only moves when Animate mode shape is on; with it off, changing phase just rescales the contour magnitudes.",
    visual: "results"
  },
  pinnedProbes: {
    title: "Pinned probes",
    body: "Click the result surface to pin a reading at that spot; up to 20 pins. Each pin re-reads whatever the panel is currently showing, so switching result mode, stress component, or frame updates every pinned number. Readings are interpolated between the nearest solved values rather than copied from a single node. You cannot place a pin while playback is running, and pins are cleared when the run, model, mesh, or variant changes.",
    visual: "results"
  },
  viewTools: {
    title: "View tools",
    body: "Display aids for inspecting the part. Show dimensions draws the overall bounding size in the viewer and lists it here, Open section clips the view with a movable plane, Fit view frames the whole model (shortcut H), and Show mesh draws the generated mesh once one exists. None of them change the model, the mesh, or any result.",
    visual: "dimensions"
  },
  sectionPlane: {
    title: "Open section",
    body: "Clips the rendered view with a flat plane so you can see inside the part. The axis buttons choose which axis the cut plane is perpendicular to, the offset slides it from 0% at the low end of the model's bounding box to 100% at the high end, and Flip cut side keeps the opposite half. This is display-only: it changes nothing about the mesh, the loads, or the solved result. In Results the cut face shows the result inside the material, in the same colors as the surface. Where the inside values are not available, the face is hatched and a note says why.",
    visual: "axis"
  },
  resultFrame: {
    title: "Frame",
    body: "Scrubs through the result frames saved by a dynamic run. The readout shows the solved time in seconds alongside the frame number, and the marker on the track is the frame where peak displacement occurs. Frames are saved at the run's output interval and at the moments of largest deformation, so this steps between stored snapshots rather than continuous time.",
    visual: "results"
  },
  loadCombinations: {
    title: "Load combinations",
    body: "Superposes already-solved load cases with signed factors, for example 1.0 x Down together with -0.5 x Side, and adds each enabled combination as its own result variant. Factors may be negative. A combination re-uses the results already computed for its cases instead of solving again, so it adds little to run time, and von Mises is recomputed from the combined stress tensor rather than scaled from each case. A case referenced by an enabled combination is solved even when that case itself is disabled; it simply does not appear as a result of its own. Static studies only. When a run produces more than one variant, a governing envelope variant is added alongside them.",
    visual: "load"
  },
  simulationProperties: {
    title: "Simulation properties",
    body: "The as-analyzed values the solver will use, after the manufacturing process is applied to the base material. Machined, moulded, SLA and MJF parts pass through unchanged, so those match the base material card exactly. FDM is the only process that lowers stiffness, density and yield together: infill and wall count set the effective density and fill factors, while the build direction relative to the governing load path decides whether layers are loaded across (weakest) or within. SLS and metal additive lower yield strength only. Poisson ratio is taken from the base material and is never modified by the process. These values preview the selection above. Press Apply material and process to make them the assigned ones.",
    visual: "results"
  },
  assignedMaterial: {
    title: "Assigned material",
    body: "The material and process actually attached to this study. The solver reads this, not the selection above. It stays empty until you press Apply material and process, and only the first assignment is used. If it points at a material that no longer exists, such as a deleted custom material, it is called out here and the run is blocked until you choose a valid one.",
    visual: "results"
  },
  modeCount: {
    title: "Number of modes",
    body: "How many vibration or buckling shapes to calculate, from 1 to 30. The lowest come first and usually matter most: the lowest natural frequency is the easiest to excite, and the lowest buckling load is the one that decides. More modes take longer. Results say how many were found, which can be fewer than asked for.",
    visual: "results"
  },
  sweepRange: {
    title: "Frequency range",
    body: "The lowest and highest frequency at which the loads repeat. Choose the range your machine or surroundings can produce: an unbalanced motor at 3000 revolutions per minute shakes at 50 Hz. The solver also uses natural frequencies up to twice the highest one, because modes just above the range still add to the movement inside it. Starting at 0 Hz includes the response to a steady load.",
    visual: "load"
  },
  sweepPoints: {
    title: "Points in the sweep",
    body: "How many evenly spaced frequencies are calculated between the lowest and the highest. More points draw a smoother curve and take a little longer. Points are always added at the natural frequencies and next to them, so a narrow peak is not missed even with few points.",
    visual: "results"
  },
  dampingRatio: {
    title: "Damping ratio",
    body: "How quickly vibration dies out, as a share of critical damping, at which a part returns to rest without swinging. 0.02 means 2%. It sets how high the peaks are at the natural frequencies, so measure it when they matter. A frequency response study uses the same ratio at every frequency and needs a value above zero. A dynamic study matches it at the first natural frequency and at four times that; vibration in between dies out a little more slowly, and faster vibration more quickly.",
    visual: "results"
  },
  yielding: {
    title: "Material can yield",
    body: "Off, stress keeps rising with the load however high it gets, and the safety factor says how far it is from yield. On, stress stops at the yield strength and the part takes a permanent set. The strength comes from the assigned material and its manufacturing process. Hardening, the rise in strength as a metal stretches, is not included. The mesh needs quadratic elements, and a run takes longer because the load is applied in steps.",
    visual: "load"
  },
  loadSteps: {
    title: "Load steps",
    body: "A nonlinear run applies the load in equal parts and finds the balance after each. Leave the field empty to let the solver decide: 10 steps when the material can yield, 1 when only contacts open. Use more steps with friction or when large areas yield, because both depend on the order in which things happen. The solver takes smaller steps by itself where the part starts to give way.",
    visual: "load"
  },
  contactOpening: {
    title: "Contact that can open",
    body: "Off, the two faces stay together: they slide along each other without friction but cannot lift off, even where the loads pull them apart. On, they separate where they are pulled and press only where they touch, which is how loose parts behave. This works in static studies and makes them nonlinear, so runs take longer. The parts must be held without the contact, or be pressed together by the loads. Movement along the contact is taken to be small.",
    visual: "support"
  },
  contactFriction: {
    title: "Friction coefficient",
    body: "How strongly the touching faces resist sliding: the largest sideways force divided by the force pressing them together. Steel on steel is about 0.1 to 0.2 with oil and 0.5 to 0.8 clean and dry. Use a measured value when the result depends on it. At 0 the faces slide freely. Friction needs a contact that can open.",
    visual: "support"
  },
  sampleModel: {
    title: "Samples",
    body: "Opens a part that is already set up for the analysis you pick, as a new project. Each part is offered only for the analyses it teaches something about. Your current project stays in Recent projects on the start screen.",
    visual: "axis"
  },
  dimensions: {
    title: "Overall dimensions",
    body: "Shows the model bounding size in the 3D viewer and side panel. X is length, Y is depth, and Z is height with Z pointing upward.",
    visual: "dimensions"
  },
  orientation: {
    title: "Orientation",
    body: "Aims the camera straight down the global X, Y, or Z axis, so you can check the part against the Z-up frame that directions, gravity, and dimensions are measured in. These buttons move the camera only: the model is never rotated, which is why the angles below stay at zero.",
    visual: "axis"
  },
  materialLibrary: {
    title: "Base material",
    body: "Selects the material family and its nominal solid properties. Manufacturing effects are applied separately after you choose a compatible process.",
    visual: "results"
  },
  bodyMaterials: {
    title: "Bodies",
    body: "Each solid body can have its own material. A body without its own choice uses the model material. Pick a body to edit its material and process below; hovering a row highlights the body in the viewer.",
    visual: "results"
  },
  manufacturingProcess: {
    title: "Manufacturing process",
    body: "Shows only processes with a validated profile for the selected material. The process controls whether solid properties or process-adjusted properties are used.",
    visual: "layers"
  },
  printSettings: {
    title: "Process settings",
    body: "Adjusts only the settings relevant to the selected additive process. FDM uses infill, walls, and build direction to estimate density, stiffness, and load-path strength.",
    visual: "layers"
  },
  printedPart: {
    title: "3D printed part",
    body: "Turns on print-specific material reduction factors. Enable this for FDM printed parts instead of assuming solid molded or machined stock.",
    visual: "layers"
  },
  infillDensity: {
    title: "Infill density",
    body: "Represents how full the interior is. Lower infill reduces effective density, stiffness, and strength, so the part bends more and fails sooner.",
    visual: "layers"
  },
  wallCount: {
    title: "Wall count",
    body: "Represents the number of solid outer perimeters. More walls improve shell stiffness and strength before the sparse infill starts carrying load.",
    visual: "layers"
  },
  layerDirection: {
    title: "Layer direction",
    body: "Choose which model axis points away from the build plate while printing. When the governing load path crosses that build axis, the part is weaker across layer lines, so the simulation reduces interlayer stiffness and strength.",
    visual: "layers"
  },
  supportPlacement: {
    title: "Support placement",
    body: "Pick the face to hold in the viewer, or choose a named selection. In a thermal study it is the face kept at a set temperature. A support acts on the whole face, not on the point you click.",
    visual: "support"
  },
  supportType: {
    title: "Support type",
    body: `Fixed holds the face still in the X, Y and Z directions you choose. Displacement moves it a set distance along one axis. Symmetry holds only the direction normal to a flat face within ${SUPPORT_GEOMETRY_POLICY.symmetryAxisToleranceDegrees}° of a global axis, like a roller or a symmetry plane. Elastic rests it on springs with a normal and a tangential stiffness per unit area (a Winkler foundation: they pull as well as push, and do not spread load). In a thermal study, a fixed temperature takes the place of a support.`,
    visual: "support"
  },
  loadPlacement: {
    title: "Load placement",
    body: "Pick the face that takes the load. The load covers the whole face: the point you click only places the viewer marker and does not change the solve. For a payload mass, pick the object being carried and its weight goes onto the face it rests on. A remote force acts from the coordinates you enter. Body forces and heat generation act on a whole body, so they need no face.",
    visual: "load"
  },
  loadType: {
    title: "Load type",
    body: "Force is a total, shared over the face by area. Pressure and surface traction are force per area. Payload mass is the weight of a carried object. Body force is force per volume. A bearing load is a pin that presses on one side of a round hole. Remote force acts at a point away from the face. Bolt preload clamps two faces together. Thermal studies use heat flux through a face and heat generation inside a body.",
    visual: "load"
  },
  loadMagnitude: {
    title: "Magnitude",
    body: "The size of the load, in the unit shown beside the field. Type another unit to convert it, such as 5 kN or 150 psi. Heat loads accept a negative value for heat taken out. The direction sets the sign of a mechanical load.",
    visual: "load"
  },
  loadDirection: {
    title: "Direction",
    body: "Into face pushes on the face and Out of face pulls on it. Along axis follows a global axis, where -Z is down with Z up, or any direction you give as X, Y and Z. A pressure is always square to the face, so it only goes into or out of it.",
    visual: "axis"
  },
  loadCases: {
    title: "Load cases",
    body: "Groups loads into named scenarios that share the same geometry, supports, material, and mesh, so only the loads differ between them. Every load belongs to exactly one case: add a second case and each load gains a Case picker to move it. Only enabled cases are solved and returned as results. A disabled case is still solved behind the scenes when an enabled combination needs it, but it never appears as a result of its own. A case cannot be deleted while it still holds loads, or while a combination refers to it.",
    visual: "load"
  },
  meshQuality: {
    title: "Mesh quality",
    body: "The mesh divides the part into small elements. Smaller ones follow the stress more closely and take longer to solve. A preset picks the element size for this part; type a size, the length of an element edge, to set it yourself. Around curves of a STEP part the last chosen preset still sets how many elements there are.",
    visual: "mesh"
  },
  runReadiness: {
    title: "Run readiness",
    body: "Lists what the study still needs before it can run, such as a material, the supports or temperatures that hold it, or its loads. What is needed depends on the analysis type; a modal study needs no loads. Items that are in order are not listed. Each open item has a button that goes to where it is fixed.",
    visual: "results"
  },
  dynamicStartTime: {
    title: "Start time",
    body: "Sets when the dynamic simulation begins. It is usually zero unless you need the result timeline to start at a later physical time.",
    visual: "results"
  },
  dynamicEndTime: {
    title: "End time",
    body: "Sets how long the dynamic simulation runs. A longer duration captures more of the response but requires more solver steps.",
    visual: "results"
  },
  dynamicTimeStep: {
    title: "Time step",
    body: "The time between two calculated moments. A vibration needs about 20 steps to be followed well, so the step should be at most a twentieth of the time one vibration takes at the lowest natural frequency. Shorter steps take longer to solve.",
    visual: "results"
  },
  dynamicOutputInterval: {
    title: "Output interval",
    body: "Sets how often a result frame is saved. Smaller intervals create smoother playback and more frames, which use more memory. The moments of largest deformation are saved as well, so peaks are not lost between frames.",
    visual: "results"
  },
  dynamicLoadProfile: {
    title: "Load profile",
    body: "Controls how the applied load changes over the simulated time, such as arriving gradually, immediately, slowly, or as one pulse.",
    visual: "load"
  },
  resultMode: {
    title: "Show on model",
    body: "Switches the color plot between stress, displacement, and safety factor so you can inspect different failure and deflection views.",
    visual: "results"
  },
  deformedShape: {
    title: "Deformed shape",
    body: "Draws the part the way it moves under load; the white outline is the original shape. Real movements are usually far too small to see, so Automatic enlarges them until the shape is easy to read. True scale draws the real movement, and Factor enlarges it by a number you type, which keeps two runs comparable. The factor in use is always written in the legend on the view. It changes the picture only, never a number in the result.",
    visual: "results"
  },
  elementEdges: {
    title: "Element edges",
    body: "Draws the edges of the solved mesh over the colors, so you can see how many elements cover a hole, a fillet or the place where the stress peaks. A peak that sits on one or two elements needs a finer mesh there before you rely on its value.",
    visual: "mesh"
  },
  runHistory: {
    title: "Run history",
    body: "Each finished run leaves its main figures, its mesh size and its setup in the project, for the last 20 runs of a study. Every run is compared with the one before it: how much each figure changed, and which settings differ. The colored fields are kept for the latest run only, so an earlier one cannot be shown on the model. Runs marked “from file” came with a project file, which can be changed outside OpenFEA. The mesh changes results too: when both the setup and the mesh changed, part of the difference can come from the mesh.",
    visual: "results"
  },
  targetSafetyFactor: {
    title: "Target safety factor",
    body: "Reverse-checks the current result to estimate how far the loads can grow for the safety factor you want. Higher targets allow less load. It gives a force when all forces push the same way, and otherwise the factor that every load and imposed displacement can be multiplied by. For a temperature, multiply its difference from the stress-free temperature, not the temperature itself.",
    visual: "results"
  },
  safetyFactorBasis: {
    title: "Safety factor basis",
    body: "Chooses what the safety factor divides by: the material yield strength (default), its ultimate strength, or an allowable stress you enter in the project stress unit. The stress is always von Mises. Changing it re-scales the stored result; it does not re-run the solve.",
    visual: "results"
  }
};

export const REQUIRED_SETTING_HELP_IDS: SettingHelpId[] = Object.keys(SETTING_HELP) as SettingHelpId[];

export const LAYER_DIRECTION_HELP_TEXT = SETTING_HELP.layerDirection.body;
