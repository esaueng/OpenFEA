import { measureBox } from "./box";
import { sizes } from "./sizes";

// There is no stress to compare, so refining would show nothing. 1.05 and 1.1
// times the size give fewer unknowns than the app takes for this case.
sizes("`scale-100k`", "2.54", measureBox, { nearby: [0.9, 0.95, 1, 1.03], refine: false });
