export const ID = "fvtt-google-sheet-sync";
export const FIELDS = {
  name: "name",
  hp: "system.attributes.hp.value",
  temp: "system.attributes.hp.temp",
  xp: "system.details.xp.value",
  ...Object.fromEntries(["str", "dex", "con", "int", "wis", "cha"].map(k => [k, `system.abilities.${k}.value`])),
  ...Object.fromEntries(["cp", "sp", "ep", "gp", "pp"].map(k => [k, `system.currency.${k}`]))
};
export const KEYS = Object.keys(FIELDS);
export const realmMap = {name:"B3",hp:"角色速查表!N15",temp:"角色速查表!N14",
  str:"I12",dex:"I13",con:"I14",int:"I15",wis:"I16",cha:"I17",xp:"AX12"};
export const defaultMap = () => Object.fromEntries(KEYS.map((k, i) => [k, "B" + (i + 2)]));
export const t = (k, args) => args ? game.i18n.format("FGS." + k, args) : game.i18n.localize("FGS." + k);
export function fail(code, data) {
  throw Object.assign(new Error(code), {code, data});
}

export function validateMap(input) {
  const mapping = {};
  const used = new Set();
  for (const key of KEYS) {
    const addr = String(input[key] ?? "").trim().toUpperCase().replace(/\$/g, "");
    if (!addr) continue;
    if (!/^[A-Z]{1,3}[1-9]\d{0,5}$/.test(addr) || used.has(addr)) fail("badMap");
    mapping[key] = addr;
    used.add(addr);
  }
  if (!used.size) fail("badMap");
  return mapping;
}

export function readEndpoint(input) {
  const url = String(input).trim();
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url)) fail("badEndpoint");
  return url;
}

export function valueFor(key, value) {
  if (key === "name") return typeof value === "string" && value.trim().length && value.length <= 256 ? value : undefined;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) value = Number(value);
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function snapshot(actor, mapping) {
  // Source values exclude temporary active effects and other derived modifiers.
  const source = actor.toObject();
  return Object.fromEntries(Object.keys(mapping).map(key => {
    let value = FIELDS[key].split(".").reduce((o, part) => o?.[part], source);
    if (value == null && key === "temp") value = 0;
    return [key, valueFor(key, value)];
  }));
}

// A missing baseline is handled without overwriting two existing, different values.
// Explicit choices always refer to the exact pair of values that the GM reviewed.
export function reconcile(mapping, baseline, actor, cells, choices = {}) {
  const pushes = {}, pulls = {}, agreed = {}, issues = [];
  for (const [key, address] of Object.entries(mapping)) {
    const local = actor[key], cell = cells[address];
    if (!cell || typeof cell.formula !== "boolean") fail("response");
    const remote = valueFor(key, cell.value);
    const empty = cell.value === "" && !cell.formula;
    const hasBase = Object.hasOwn(baseline, key), base = baseline[key];
    const choice = choices[key];
    const pick = choice && local === choice.local && cell.value === choice.raw && cell.formula === choice.formula ? choice.side : null;
    const issue = kind => issues.push({key, address, kind, local, raw: cell.value, formula: cell.formula});
    if (local === undefined) {
      if (pick === "remote" && remote !== undefined) pulls[key] = remote;
      else issue("invalidActor");
      continue;
    }
    if (local === remote) { agreed[key] = local; continue; }
    if (pick === "local" && !cell.formula) { pushes[key] = local; continue; }
    if (remote === undefined && !empty) { issue("invalidSheet"); continue; }
    if (pick === "remote" && remote !== undefined) { pulls[key] = remote; continue; }
    if (cell.formula && remote !== undefined && hasBase && local === base) { pulls[key] = remote; continue; }
    if (empty && !hasBase) { pushes[key] = local; continue; }
    if (!hasBase || empty || (local !== base && remote !== base)) { issue("conflict"); continue; }
    if (local === base) pulls[key] = remote;
    else if (!cell.formula) pushes[key] = local;
    else issue("formulaConflict");
  }
  return {pushes, pulls, agreed, issues};
}
