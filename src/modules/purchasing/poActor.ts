import type { Request } from "express";
import { getUserPermissions } from "../../core/permissions/resolve.service";
import { requestUserId } from "../../middleware/requireUser";
import type { PoActor } from "./purchaseOrder.service";

/** The signed-in user as the purchasing services' ownership checks need them. */
export async function poActor(req: Request): Promise<PoActor> {
  const userId = requestUserId(req);
  const perms = await getUserPermissions(req.user!);
  return { userId, superAdmin: perms.has("*") };
}
