import { enHouse, esHouse } from "./i18n-house.ts";
import type { HouseDictionary } from "./i18n-house.ts";
import type { Language } from "../shared/api.js";
/** The words of the new look, in the language the state says. */
export const house = (language: Language): HouseDictionary => language === "es" ? esHouse : enHouse;
