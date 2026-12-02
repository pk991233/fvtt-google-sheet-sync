import {ID, KEYS, defaultMap, realmMap, t, validateMap, readEndpoint, valueFor, fail} from "./model.mjs";
import {actorKey, findActor, linkedKeys, load, save, forget, request, reports, exclusive, syncActor} from "./sync.mjs";

const escape = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const button = (action, label) => ({action, label:t(label), callback: (_e, b) => ({action, data:new FormData(b.form)})});
const dialogs = () => foundry.applications.api.DialogV2;
function message(err) { return typeof err?.code === "string" && game.i18n.has("FGS." + err.code) ? t(err.code) : t("unexpected"); }
function reportError(err) { ui.notifications.error(message(err)); }
function input(name, value, type="text") { return `<input type="${type}" name="${name}" value="${escape(value)}" autocomplete="off">`; }
function row(label, field) { return `<label class="fgs-row"><span>${escape(label)}</span>${field}</label>`; }
const busyDialogs = new Set();
const timers = new Map(), failures = new Map();
const validActor = actor => actor?.documentName === "Actor" && actor.type === "character" && !actor.pack;

async function ask(title, content, buttons) {
  return dialogs().wait({window:{title}, content:`<section class="fgs-panel">${content}</section>`,
    buttons, rejectClose:false, modal:true, position:{width:580}});
}
function randomLink() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return [...bytes].map(n => n.toString(16).padStart(2, "0")).join("");
}

export function targetFrom(text) {
  const target = String(text ?? "").trim();
  if (!target) fail("badTab");
  if (!/^https?:/i.test(target)) return {title:target};
  let url;
  try { url = new URL(target); } catch { fail("badTab"); }
  const book = /^\/spreadsheets\/d\/([\w-]+)(?:\/|$)/.exec(url.pathname)?.[1];
  const gid = new URLSearchParams(url.hash.slice(1)).get("gid") ?? url.searchParams.get("gid");
  if (url.origin !== "https://docs.google.com" || !book || !/^\d+$/.test(gid ?? "")) fail("badTab");
  return {book, gid:Number(gid)};
}

async function configure(actor, old) {
  const key = actorKey(actor);
  let draft = old || {endpoint:"",secret:"",target:"角色卡",preset:true,create:false,map:{}};
  while (true) {
    const modes = `<select name="mode"><option value="realm" ${draft.preset ? "selected":""}>${t("realm")}</option><option value="template" ${draft.create ? "selected":""}>${t("template")}</option><option value="existing" ${!draft.create && !draft.preset ? "selected":""}>${t("existing")}</option></select>`;
    const inputs = KEYS.map(k => row(t("f_"+k), input(k, draft.map[k]))).join("");
    const guide = `<p>${t("setupHint")} <a href="modules/${ID}/bridge/Code.gs" target="_blank" rel="noopener" download="Code.gs">Code.gs</a></p>`;
    const form = guide + row(t("endpoint"), input("endpoint", draft.endpoint)) + row(t("secret"), input("secret", draft.secret, "password"))
      + row(t("mode"), modes) + row(t("target"), input("target",draft.target))
      + `<p>${t("realmHint")}</p><details><summary>${t("mapTitle")}</summary><p>${t("mapHint")}</p>${inputs}</details>`;
    const actions = [button("connect","connect"), button("cancel","cancel")];
    if (old?.pending) actions.push(button("discard","discard"));
    const res = await ask(t("connect"), form, actions);
    if (res?.action === "discard" && await dialogs().confirm({window:{title:t("discard")},content:t("discardHint"),rejectClose:false})) forget(key);
    if (res?.action !== "connect") return;
    const d = Object.fromEntries(res.data), create = d.mode === "template", preset = d.mode === "realm";
    draft = {endpoint:d.endpoint.trim(),secret:d.secret.trim(),target:d.target.trim(),create,preset,
      map:Object.fromEntries(KEYS.map(k => [k, d[k]]))};
    let rec;
    try {
      let where;
      if (preset && /^https:\/\/docs\.google\.com\/spreadsheets\/d\/[\w-]+(?:\/[^#]*)?$/.test(draft.target)) {
        where = {title:"角色卡",book:new URL(draft.target).pathname.split("/")[3]};
      } else where = targetFrom(draft.target);
      if (create && !where.title) fail("badTab");
      if (!draft.secret) fail("auth");
      const map = preset ? realmMap : create ? defaultMap() : validateMap(draft.map);
      const endpoint = readEndpoint(draft.endpoint);
      if (old?.pending && (old.endpoint !== endpoint || old.target !== draft.target || old.create !== create || old.preset !== preset)) fail("pendingChange");
      rec = {...draft, ...where, endpoint, map, base:{}, link:old?.link ?? randomLink(), pending:true};
      await exclusive(key, async () => {
        save(key, rec);
        old = rec;
        const result = await request(rec, "bind", {create,title:where.title,labels:[t("field"),...KEYS.map(k=>t("f_"+k))]});
        if (typeof result.book !== "string" || !/^[\w-]+$/.test(result.book) || !Number.isSafeInteger(result.gid)) fail("response");
        rec = {...rec, book:result.book, gid:result.gid, title:result.title, pending:false};
        save(key, rec);
        await syncActor(actor, rec);
      });
      await manage(actor);
      return;
    } catch (err) {
      reportError(err);
      if (load(key)?.pending === false) return;
      if (["auth","claimed","exists","wrongBook","tabMissing","request","layout"].includes(err.code)) {
        forget(key); old = null;
      }
    }
  }
}

async function review(actor) {
  const key = actorKey(actor);
  const result = await exclusive(key, () => syncActor(actor, load(key)));
  if (!result.issues.length) { ui.notifications.info(t("synced")); return; }
  const items = result.issues.map(i => {
    const options = [`<option value="">${t("defer")}</option>`];
    if (i.local !== undefined && !i.formula) options.push(`<option value="local">${t("useActor")}</option>`);
    if (valueFor(i.key,i.raw) !== undefined) options.push(`<option value="remote">${t("useSheet")}</option>`);
    return `<fieldset><legend>${escape(t("f_"+i.key))} · ${escape(i.address)}</legend><p>${escape(t(i.kind))}</p>`
      + `<div>${t("actorValue")} <strong>${escape(i.local ?? "—")}</strong> ／ ${t("sheetValue")} <strong>${escape(i.raw === "" ? "—":i.raw)}</strong></div>`
      + `<select name="${i.key}">${options.join("")}</select></fieldset>`;
  }).join("");
  const res = await ask(t("review"),items,[button("apply","apply"),button("cancel","cancel")]);
  if (res?.action !== "apply") return;
  const picks = Object.fromEntries(result.issues.map(i => [i.key,{...i,side:res.data.get(i.key)}]));
  const next = await exclusive(key, () => syncActor(actor, load(key), picks));
  ui.notifications.info(next.issues.length ? t("needsReview",{n:next.issues.length}) : t("synced"));
}

async function manage(actor) {
  const key = actorKey(actor), rec = load(key);
  if (!rec || rec.pending) { await configure(actor,rec); return; }
  const status = reports.get(key);
  const url = "https://docs.google.com/spreadsheets/d/" + encodeURIComponent(rec.book) + "/edit#gid=" + Number(rec.gid);
  const msg = status?.issues.length ? t("needsReview",{n:status.issues.length}) : status ? t("synced") : t("awaitSync");
  const state = failures.has(key) ? failures.get(key) : msg;
  const mapping = Object.entries(rec.map).map(([k,v]) => `<li>${escape(t("f_"+k))} → ${escape(v)}</li>`).join("");
  const content = `<p><a href="${url}" target="_blank" rel="noopener">${escape(rec.title)} ↗</a></p><p>${escape(state)}</p><p>${t("online")}</p><details><summary>${t("mapTitle")}</summary><ul>${mapping}</ul></details>`;
  const res = await ask(t("menu"),content,[button("sync","sync"), button("unlink","unlink"), button("close","close")]);
  if (res?.action === "sync") { await review(actor); failures.delete(key); }
  if (res?.action === "unlink" && await dialogs().confirm({window:{title:t("unlink")},content:t("unlinkHint"),rejectClose:false})) {
    await exclusive(key, async () => {
      try { await request(rec,"unbind"); } catch (err) { if (err.code !== "unpaired") throw err; }
      forget(key); reports.delete(key); failures.delete(key);
    });
  }
}

function openPanel(actor) {
  if (!game.user.isGM || !validActor(actor)) return;
  const key = actorKey(actor);
  if (busyDialogs.has(key)) return;
  busyDialogs.add(key);
  manage(actor).catch(reportError).finally(() => busyDialogs.delete(key));
}

async function auto(key) {
  if (!game.user.isGM) return;
  const rec = load(key);
  if (!rec || rec.pending) return;
  try {
    const actor = await findActor(key);
    if (!validActor(actor)) return;
    const old = reports.get(key);
    const r = await exclusive(key, () => syncActor(actor,load(key)));
    failures.delete(key);
    if (r.issues.length && r.issues.length !== old?.issues.length) ui.notifications.warn(t("actorReview",{name:actor.name,n:r.issues.length}));
  } catch (err) {
    if (err.code === "busy" || err.code === "changed") return;
    const msg = message(err);
    if (failures.get(key) !== msg) ui.notifications.warn(msg);
    failures.set(key,msg);
  }
}

function schedule(actor) {
  if (!game.user.isGM || !validActor(actor)) return;
  const key = actorKey(actor);
  if (!load(key)) return;
  clearTimeout(timers.get(key));
  timers.set(key,setTimeout(() => { timers.delete(key); void auto(key); },900));
}

Hooks.once("init", () => {
  if (game.release.generation !== 13 || game.system.id !== "dnd5e" || !/^5\./.test(game.system.version)) return;
  Hooks.on("getHeaderControlsApplicationV2", (app, controls) => {
    if (game.user.isGM && validActor(app.document)) controls.push({action:"fgsOpen",icon:"fa-solid fa-table",label:"FGS.menu",onClick:() => openPanel(app.document)});
  });
  Hooks.on("getActorSheetHeaderButtons", (app, buttons) => {
    if (game.user.isGM && validActor(app.actor)) buttons.unshift({label:t("menu"),class:"fgs-open",icon:"fas fa-table",onclick:() => openPanel(app.actor)});
  });
  Hooks.on("updateActor", (actor,_changes,options) => { if (!options?.fvttGoogleSheetSync) schedule(actor); });
  Hooks.on("updateToken", token => { if (!token.actorLink) schedule(token.actor); });
  Hooks.once("ready", () => {
    if (!game.user.isGM) return;
    const poll = async () => {
      try { for (const key of linkedKeys()) await auto(key); }
      finally { setTimeout(poll,30000); }
    };
    void poll();
  });
});
