import type { Request, Response } from "express";
import { handle } from "../../dto/httpResponse";
import { parseActivityQuery } from "../../validation/workspace";
import { workspaceService } from "./workspace.service";

export class WorkspaceController {
  myTasks = async (req: Request, res: Response) => {
    return handle(res, "Failed to load your tasks", "Tasks retrieved", () =>
      workspaceService.myTasks(String(req.user!._id)),
    );
  };

  team = async (_req: Request, res: Response) => {
    return handle(res, "Failed to load team", "Team retrieved", () =>
      workspaceService.team(),
    );
  };

  activity = async (req: Request, res: Response) => {
    return handle(res, "Failed to load activity", "Activity retrieved", () =>
      workspaceService.activity(parseActivityQuery(req.query)),
    );
  };
}
