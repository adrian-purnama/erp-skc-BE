/**
 * Public contract of the itemMaster module (ADR-0001).
 * Other modules import from here only; everything else in this folder is private.
 * Routers are mounted from `src/index.ts` via their route files (RBAC category).
 */

export {
  labourItemIds,
  loadItemMeta,
  type ItemMeta,
  type UomMeta,
} from "./itemMeta";
export {
  assertItemUomsBelong,
  getActiveItem,
  getItemFolderPaths,
  getItemRefs,
  getItemUomRows,
  itemIdsWithTarif,
  listActiveItems,
  listItemUoms,
  listUomsOfItems,
  resolveItemTarif,
  type ItemRefDto,
  type ItemUomRowDto,
} from "./itemMaster.public";
export type { ItemUomOutDto } from "../../dto/itemMaster.dto";
