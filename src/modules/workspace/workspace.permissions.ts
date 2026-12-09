import type { PermissionDef } from "../../core/permissions/types";

export const WORKSPACE_PERMS = [
  { key: "workspace.team.view", label: "View team tracking and activity" },
] as const satisfies readonly PermissionDef[];
