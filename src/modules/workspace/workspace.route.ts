import { createRouter } from "../../core/permissions/routing";
import { requirePermission } from "../../core/permissions/requirePermission";
import { requireUser } from "../../middleware/requireUser";
import { WorkspaceController } from "./workspace.controller";

const router = createRouter();
const controller = new WorkspaceController();

/** Signed-in user's own open work. */
router.get("/my-tasks", requireUser, controller.myTasks);

router.get(
  "/team",
  requireUser,
  requirePermission({ key: "workspace.team.view" }),
  controller.team,
);

router.get(
  "/activity",
  requireUser,
  requirePermission({ key: "workspace.team.view" }),
  controller.activity,
);

export default router;
