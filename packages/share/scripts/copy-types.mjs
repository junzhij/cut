import { cp } from "node:fs/promises";
if (process.env.HF_SKIP_DTS === "1") process.exit(0);
await cp("src/signInReturn.d.mts", "dist/signInReturn.d.mts");
await cp("src/ownOriginPageLoad.d.mts", "dist/ownOriginPageLoad.d.mts");
await cp("src/referencedFont.d.mts", "dist/referencedFont.d.mts");
await cp("src/sources/types.d.ts", "dist/sources/types.d.ts");
