import "../../../test/guard.mjs";
import { part } from "./dual-ways-part.mjs";
// Stopped transitions, row cosmic-off, variants a,b.
await part("off-ab", "cosmic-off", "a,b");
