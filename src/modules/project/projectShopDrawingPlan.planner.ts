import type { ShopDrawingFileKind } from "../../models/projectShopDrawingItem.model";

/** Who prepares one file of a shop drawing item, and when. All optional. */
export type FilePlan = {
  picUserId: string | null;
  /** YYYY-MM-DD (Jakarta) or null. */
  plannedStart: string | null;
  plannedFinish: string | null;
};

/** Absent = keep the current value; null = clear it. */
export type FilePlanPatch = Partial<FilePlan>;

/** Merges a patch into a plan; the end may not fall before the start. */
export function applyFilePlanPatch(current: FilePlan | undefined, patch: FilePlanPatch): FilePlan {
  const next: FilePlan = {
    picUserId: patch.picUserId !== undefined ? patch.picUserId : (current?.picUserId ?? null),
    plannedStart:
      patch.plannedStart !== undefined ? patch.plannedStart : (current?.plannedStart ?? null),
    plannedFinish:
      patch.plannedFinish !== undefined ? patch.plannedFinish : (current?.plannedFinish ?? null),
  };
  if (next.plannedStart && next.plannedFinish && next.plannedFinish < next.plannedStart) {
    throw new Error("Plan end is before plan start");
  }
  return next;
}

export type PlannedItem = {
  itemId: string;
  projectId: string;
  label: string;
  drawingPlan: FilePlan;
  productionPlan: FilePlan;
};

export type ShopDrawingFileTask = FilePlan & {
  itemId: string;
  projectId: string;
  label: string;
  fileKind: ShopDrawingFileKind;
  /** First upload of that file on the item (ISO), or null. */
  realizedAt: string | null;
};

/**
 * One task per item file that has a PIC. `realized` is keyed `itemId:kind`.
 * `userId` limits to one PIC.
 */
export function shopDrawingFileTasks(
  items: PlannedItem[],
  realized: Map<string, string>,
  userId?: string,
): ShopDrawingFileTask[] {
  return items.flatMap((item) =>
    (
      [
        ["drawing", item.drawingPlan],
        ["production", item.productionPlan],
      ] as const
    ).flatMap(([fileKind, plan]) => {
      if (!plan.picUserId) return [];
      if (userId && plan.picUserId !== userId) return [];
      return [
        {
          ...plan,
          itemId: item.itemId,
          projectId: item.projectId,
          label: item.label,
          fileKind,
          realizedAt: realized.get(`${item.itemId}:${fileKind}`) ?? null,
        },
      ];
    }),
  );
}
