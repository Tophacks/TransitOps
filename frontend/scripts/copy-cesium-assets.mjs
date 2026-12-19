import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
const source = join(process.cwd(), "node_modules", "cesium", "Build", "Cesium");
const output = join(process.cwd(), "public", "cesium");
mkdirSync(output, { recursive: true });
for (const dir of ["Workers", "Assets", "ThirdParty", "Widgets"]) {
  cpSync(join(source, dir), join(output, dir), { recursive: true });
}
