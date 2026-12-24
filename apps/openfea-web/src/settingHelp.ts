export type SettingHelpId =
  | "sampleModel"
  | "dimensions"
  | "materialLibrary"
  | "bodyMaterials"
  | "manufacturingProcess"
  | "printSettings"
  | "infillDensity"
  | "wallCount"
  | "layerDirection"
  | "meshQuality"
  | "dynamicStartTime"
  | "dynamicEndTime"
  | "dynamicTimeStep"
  | "dynamicOutputInterval"
  | "dynamicLoadProfile"
  | "runHistory"
  | "modalMassParticipation"
  | "pinnedProbes"
  | "simulationProperties"
  | "modeCount"
  | "sweepRange"
  | "sweepPoints"
  | "dampingRatio"
  | "yielding"
  | "loadSteps"
  | "contactOpening"
  | "contactFriction"
  | "goalSafetyFactor";

export interface SettingHelp {
  title: string;
  body: string;
}

export const SETTING_HELP: Record<SettingHelpId, SettingHelp> = {
  modalMassParticipation: {
    title: "Effective mass",
    body: "How much of the mass that is free to move each shape shifts along X, Y and Z, and all listed shapes together. A shape with a large share along an axis responds strongly when the part is shaken along it. It is a common check that the shapes together reach about 80 to 90% along each axis that matters. Mass at the supports never moves and is not counted. The shares belong to the mesh that the frequencies were solved on, which has linear elements where a large quadratic mesh was simplified."
  },
  pinnedProbes: {
    title: "Pinned points",
    body: "Keeps the reading at a spot of the result; up to 20 pins. With a mouse, press the spot. With a finger, tap it and choose Read the value here. Each pin reads what the part shows now, so another result, another stress or another moment changes every pinned number. Of a load over time each pin has a column in the table, with its reading at every saved moment. Readings are interpolated between the nearest solved values rather than copied from a single node. Stress is averaged over the elements around the spot, so it can read below the highest element value. You cannot place a pin while playback is running, and pins go when the run, the part, the mesh or the load case changes."
  },
  simulationProperties: {
    title: "Material as calculated",
    body: "The values the run uses, after the manufacturing process is applied to the base material. Machined, moulded, SLA and MJF parts pass through unchanged, so nothing is listed for those. FDM is the only process that lowers stiffness, density and yield together: infill and wall count set the effective density and fill factors, while the build direction, compared with the direction of the load, decides whether layers are loaded across (weakest) or within. SLS and metal additive lower yield strength only. Poisson ratio is taken from the base material and is never modified by the process."
  },
  modeCount: {
    title: "Number of shapes",
    body: "How many vibration or buckling shapes to calculate, from 1 to 30. The lowest come first and usually matter most: the lowest natural frequency is the easiest to excite, and the lowest buckling load is the one that decides. More shapes take longer. Results say how many were found, which can be fewer than asked for."
  },
  sweepRange: {
    title: "Frequency range",
    body: "The lowest and highest frequency at which the loads repeat. Choose the range your machine or surroundings can produce: an unbalanced motor at 3000 revolutions per minute shakes at 50 Hz. The solver also uses natural frequencies up to twice the highest one, because shapes just above the range still add to the movement inside it. Starting at 0 Hz includes the response to a steady load."
  },
  sweepPoints: {
    title: "Points in the range",
    body: "How many evenly spaced frequencies are calculated between the lowest and the highest. More points draw a smoother curve and take a little longer. Points are always added at the natural frequencies and next to them, so a narrow peak is not missed even with few points."
  },
  dampingRatio: {
    title: "Damping ratio",
    body: "How quickly vibration dies out, as a share of critical damping, at which a part returns to rest without swinging. 0.02 means 2%. It sets how high the peaks are at the natural frequencies, so measure it when they matter. A frequency response study uses the same ratio at every frequency and needs a value above zero. A load over time study matches it at the first natural frequency and at four times that; vibration in between dies out a little more slowly, and faster vibration more quickly."
  },
  yielding: {
    title: "Material can yield",
    body: "Off, stress keeps rising with the load however high it gets, and the safety factor says how far it is from yield. On, stress stops at the yield strength and the strain beyond that is permanent. The strength comes from the assigned material and its manufacturing process. Hardening, the rise in strength as a metal stretches, is not included. The mesh needs quadratic elements, and a run takes longer because the load is applied in steps."
  },
  loadSteps: {
    title: "Load steps",
    body: "A nonlinear run applies the load in equal parts and finds the balance after each. Leave the field empty to let the solver decide: 10 steps when the material can yield, 1 when only contacts open. Use more steps with friction or when large areas yield, because both depend on the order in which things happen. The solver takes smaller steps by itself where the part starts to give way."
  },
  contactOpening: {
    title: "Contact that can open",
    body: "Off, the two faces stay together: they slide along each other without friction but cannot lift off, even where the loads pull them apart. On, they separate where they are pulled and press only where they touch, which is how loose parts behave. This works in static stress studies and makes them nonlinear, so runs take longer. The parts must be held without the contact, or be pressed together by the loads. Movement along the contact is taken to be small."
  },
  contactFriction: {
    title: "Friction coefficient",
    body: "How strongly the touching faces resist sliding: the largest sideways force divided by the force pressing them together. Steel on steel is about 0.1 to 0.2 with oil and 0.5 to 0.8 clean and dry. Use a measured value when the result depends on it. At 0 the faces slide freely. Friction needs a contact that can open."
  },
  sampleModel: {
    title: "Samples",
    body: "Opens a part that is already set up for the analysis named beside it, as a new project. Your current project stays listed under Your projects on the start page."
  },
  dimensions: {
    title: "Overall dimensions",
    body: "The size of the smallest box around the part, along the global axes. X is length, Y is depth and Z is height, pointing up."
  },
  materialLibrary: {
    title: "Base material",
    body: "The material and its values as a solid block. What the manufacturing process changes comes on top, once you choose one."
  },
  bodyMaterials: {
    title: "Bodies",
    body: "Each solid body can have its own material. A body without its own choice has the material of the part. Pick a body to edit its material and process below; pointing at a row lights up the body."
  },
  manufacturingProcess: {
    title: "Manufacturing process",
    body: "Shows only the processes that this material has tested values for. The process decides whether the values of a solid block are used, or adjusted ones."
  },
  printSettings: {
    title: "Process settings",
    body: "The settings of the printing process you chose. For FDM, infill, walls and build direction give the density, the stiffness and the strength."
  },
  infillDensity: {
    title: "Infill density",
    body: "How full the inside is. Less infill makes the part lighter, softer and weaker, so it bends more and gives way sooner."
  },
  wallCount: {
    title: "Wall count",
    body: "The number of solid outer walls. More walls make the part stiffer and stronger, because they carry the load before the infill does."
  },
  layerDirection: {
    title: "Layer direction",
    body: "The axis of the part that points away from the build plate while printing. A load along that axis pulls the layers apart, where the part is weaker, so the run uses less stiffness and strength."
  },
  meshQuality: {
    title: "Mesh quality",
    body: "The mesh divides the part into small elements. Smaller ones follow the stress more closely and take longer to solve. A preset picks the element size for this part; type a size, the length of an element edge, to set it yourself. Around curves of a STEP part the last chosen preset still sets how many elements there are."
  },
  dynamicStartTime: {
    title: "Start time",
    body: "When the study begins. It is usually zero."
  },
  dynamicEndTime: {
    title: "End time",
    body: "How much time the study covers. A longer time shows more of the vibration, but takes more time steps."
  },
  dynamicTimeStep: {
    title: "Time step",
    body: "The time between two calculated moments. A vibration needs about 20 steps to be followed well, so the step should be at most a twentieth of the time one vibration takes at the lowest natural frequency. Shorter steps take longer to solve."
  },
  dynamicOutputInterval: {
    title: "Output interval",
    body: "How often a moment is saved. More moments play more smoothly, but use more memory. The moments of largest deformation are saved as well, so no peak is lost between two of them."
  },
  dynamicLoadProfile: {
    title: "Load profile",
    body: "How the load changes over the time of the study: it can grow evenly, act at once, grow smoothly, or come as one pulse."
  },
  runHistory: {
    title: "Runs",
    body: "Each finished run leaves its main figures, its mesh size and its setup in the project, for the last 20 runs of a study. Every run is compared with the one before it: how much each figure changed, and which settings differ. Tick two of them to see both side by side on one scale. The latest runs keep their pictures in this browser; an older one keeps its figures only. Highest stress and safety factor are the ones that the answer judges, away from sharp corners and held edges; where that is not known, “whole part” stands with the figure. Runs marked “from file” came with a project file, which can be changed outside OpenFEA. The mesh changes results too: when both the setup and the mesh changed, part of the difference can come from the mesh."
  },
  goalSafetyFactor: {
    title: "Safety factor asked for",
    body: "How many times the strength has to be above the highest stress. With 2, the part takes twice the loads before it reaches its strength. The answer above the part says whether every load case has it."
  }
};
