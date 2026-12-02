import {ID, FIELDS, fail, readEndpoint, reconcile, snapshot} from "./model.mjs";

const prefix = () => [ID, game.world.id, game.user.id, ""].join("/");
const storageKey = actorKey => prefix() + actorKey;
export const load = key => JSON.parse(localStorage.getItem(storageKey(key)) || "null");
export const save = (key, record) => localStorage.setItem(storageKey(key), JSON.stringify(record));
export const forget = key => localStorage.removeItem(storageKey(key));
export function linkedKeys() {
  return Object.keys(localStorage).filter(k => k.startsWith(prefix())).map(k => k.slice(prefix().length));
}
export const actorKey = actor => actor.isToken ? actor.token.uuid : actor.uuid;
export async function findActor(key) {
  const doc = await fromUuid(key);
  return doc?.documentName === "Token" ? doc.actor : doc;
}

export async function request(record, op, payload = {}) {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 35000);
  try {
    const response = await fetch(readEndpoint(record.endpoint), {
      method: "POST", credentials: "omit", referrerPolicy: "no-referrer", signal: controller.signal,
      headers: {"Content-Type": "text/plain;charset=UTF-8"},
      body: JSON.stringify({version: 1, op, key: record.secret, link: record.link, gid: record.gid, book: record.book, preset:!!record.preset, ...payload})
    });
    if (!response.ok) fail("network");
    const body = await response.json();
    if (!body.ok) fail(BRIDGE_ERRORS.has(body.error) ? body.error : "response");
    if (body.version !== 1) fail("response");
    return body;
  } catch (err) {
    if (err.code && typeof err.code === "string") throw err;
    fail("network");
  } finally { clearTimeout(timer); }
}
const BRIDGE_ERRORS = new Set(["request","auth","busy","wrongBook","exists","tabMissing","claimed","unpaired","changed","merged","outOfGrid","bridgeError","layout"]);

export const reports = new Map();
const active = new Set();

export async function exclusive(key, work) {
  if (!game.user.isGM || active.has(key)) fail("busy");
  active.add(key);
  try {
    if (globalThis.navigator?.locks) {
      return await navigator.locks.request(storageKey(key), {ifAvailable:true}, lock => {
        if (!lock) fail("busy");
        return work();
      });
    }
    return await work();
  } finally { active.delete(key); }
}

export async function syncActor(actor, record, choices = {}) {
  const key = actorKey(actor), addresses = Object.values(record.map);
  const {cells} = await request(record, "read", {addresses});
  if (!cells || typeof cells !== "object") fail("response");
  const local = snapshot(actor, record.map);
  const plan = reconcile(record.map, record.base, local, cells, choices);
  const writes = Object.entries(plan.pushes).map(([field, value]) => ({
    address: record.map[field], value, expected: cells[record.map[field]].value
  }));
  if (writes.length) await request(record, "write", {addresses, writes});
  const current = snapshot(actor, record.map), updates = {};
  const base = {...record.base, ...plan.agreed, ...plan.pushes};
  for (const [field, value] of Object.entries(plan.pulls)) {
    // A player might have edited this field during the Google request.
    if (current[field] === local[field]) updates[FIELDS[field]] = value;
  }
  // Persist acknowledged Google writes even if Foundry validation of a pull fails.
  save(key, {...record, base});
  if (Object.keys(updates).length) {
    await actor.update(updates, {fvttGoogleSheetSync: true});
    const applied = snapshot(actor, record.map);
    for (const [field, value] of Object.entries(plan.pulls)) {
      if (applied[field] === value) base[field] = value;
    }
    save(key, {...record, base});
  }
  const result = {issues: plan.issues, at: Date.now()};
  reports.set(key, result);
  return result;
}
