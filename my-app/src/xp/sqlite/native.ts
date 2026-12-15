import { Platform } from "react-native";
import { localStorageAdapter } from "../../storage/local";
import {
  ProductionXPRepository,
  PRODUCTION_XP_DATABASE,
  authorizeProductionName,
} from "./production";
/** Explicit factory only; importing this module opens no database and activates nothing. */
export function createProductionXPRepository(): ProductionXPRepository {
  return new ProductionXPRepository(localStorageAdapter, async () => {
    if (
      Platform.OS === "web" &&
      (typeof SharedArrayBuffer !== "function" ||
        !globalThis.crossOriginIsolated)
    ) {
      throw Error(
        "XP SQLite requires SharedArrayBuffer and cross-origin isolation",
      );
    }
    const { openLabDatabase } = await import("./expo-database");
    return openLabDatabase(PRODUCTION_XP_DATABASE, authorizeProductionName);
  });
}
