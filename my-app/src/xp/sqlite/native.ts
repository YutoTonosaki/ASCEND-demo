import { localStorageAdapter } from "../../storage/local";
import { openLabDatabase } from "./expo-database";
import {
  ProductionXPRepository,
  PRODUCTION_XP_DATABASE,
  authorizeProductionName,
} from "./production";
/** Explicit factory only; importing this module opens no database and activates nothing. */
export function createProductionXPRepository(): ProductionXPRepository {
  return new ProductionXPRepository(localStorageAdapter, () =>
    openLabDatabase(PRODUCTION_XP_DATABASE, authorizeProductionName),
  );
}
