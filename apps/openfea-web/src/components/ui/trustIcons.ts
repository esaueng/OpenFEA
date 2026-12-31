import { AlertTriangle, CircleAlert, CircleCheck, Contrast, Info, type LucideIcon } from "lucide-react";
import type { TrustStatus } from "../../state/trust";

export const TRUST_ICONS: Record<TrustStatus, LucideIcon> = { pass: CircleCheck, info: Info, assumed: Contrast, check: CircleAlert, concern: AlertTriangle };
