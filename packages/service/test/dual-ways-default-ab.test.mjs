import "../../../test/guard.mjs";
import { part } from "./dual-ways-part.mjs";
// Stopped transitions, row default, variants a,b.
await part("default-ab", "default", "a,b");
