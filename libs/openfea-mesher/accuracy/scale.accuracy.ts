import { measureBox } from "./box";
import { sizes } from "./sizes";

// There is no stress to compare, so refining would show nothing. 0.9 times the
// size is left out, because it would take the most time by far.
sizes("`scale-100k`", "2.22", measureBox, { nearby: [0.95, 1, 1.05, 1.1], refine: false });
