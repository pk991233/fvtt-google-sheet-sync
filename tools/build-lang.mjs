import fs from "node:fs";
import {fileURLToPath} from "node:url";
import path from "node:path";
const root=fileURLToPath(new URL("../lang/",import.meta.url));
export function merge(enAI, enHuman, localAI, localHuman) {
  return {FGS:{...enAI.FGS, ...enHuman.FGS, ...localAI.FGS, ...localHuman.FGS}};
}
const read = (folder,lang) => JSON.parse(fs.readFileSync(path.join(root,folder,lang+".json"),"utf8"));
for (const lang of ["en","zh-cn","zh-tw"]) {
  const merged=merge(read("ai","en"),read("community","en"),read("ai",lang),read("community",lang));
  fs.writeFileSync(path.join(root,lang+".json"),JSON.stringify(merged,null,2)+"\n");
}
