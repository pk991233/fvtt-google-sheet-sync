import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {defaultMap, realmMap, reconcile, validateMap, valueFor, readEndpoint} from "../scripts/model.mjs";
import {merge} from "../tools/build-lang.mjs";

const cell=(value,formula=false)=>({value,formula});
test("three-way merge combines independent changes and isolates conflicts",()=>{
  const map={hp:"B2",temp:"B3",gp:"B4",name:"B5"}, base={hp:10,temp:5,gp:10,name:"A"};
  const result=reconcile(map,base,{hp:7,temp:5,gp:5,name:"A"},{B2:cell(10),B3:cell(0),B4:cell(6),B5:cell("A")});
  assert.deepEqual(result.pushes,{hp:7});assert.deepEqual(result.pulls,{temp:0});assert.deepEqual(result.agreed,{name:"A"});
  assert.equal(result.issues[0].key,"gp");
});
test("first link, zeros, invalid data, formulas, and stale choices",()=>{
  const rec=(base,a,s,choices={})=>reconcile({hp:"A1"},base,{hp:a},{A1:s},choices);
  assert.deepEqual(rec({},0,cell("")).pushes,{hp:0});
  assert.equal(rec({},4,cell(6,true)).issues.length,1);
  assert.equal(rec({hp:4},4,cell(6,true)).pulls.hp,6);
  assert.equal(rec({hp:4},5,cell(4,true)).issues[0].kind,"formulaConflict");
  assert.equal(rec({hp:4},4,cell("error")).issues[0].kind,"invalidSheet");
  assert.equal(rec({hp:4},4,cell("")).issues.length,1);
  const choice={hp:{local:5,raw:6,formula:false,side:"local"}};
  assert.equal(rec({hp:4},5,cell(6),choice).pushes.hp,5);
  assert.equal(rec({hp:4},5,cell(7),choice).issues.length,1);
  assert.equal(rec({hp:4},5,cell(6,true),choice).issues.length,1);
});
test("map, endpoint and field allowlists",()=>{
  assert.equal(Object.keys(defaultMap()).length,15);assert.equal(Object.keys(realmMap).length,10);
  assert.deepEqual(validateMap({hp:"$b$2",x:"A23"}),{hp:"B2"});
  assert.throws(()=>validateMap({hp:"B2",gp:"b2"}));assert.throws(()=>validateMap({hp:"A1:B1"}));
  assert.throws(()=>readEndpoint("https://example.org/"));assert.equal(valueFor("gp",false),undefined);
});
test("language packs preserve community priority, locale fallback and parameters",()=>{
 const packs=["en","zh-cn","zh-tw"].map(l=>JSON.parse(fs.readFileSync(new URL("../lang/"+l+".json",import.meta.url))));
 const keys=Object.keys(packs[0].FGS).sort();
 for(const p of packs){assert.deepEqual(Object.keys(p.FGS).sort(),keys);assert.match(p.FGS.actorReview,/\{name\}/);assert.match(p.FGS.actorReview,/\{n\}/);}
 const human={FGS:{menu:"人工"}};
 const mixed=merge(packs[0],{FGS:{extra:"fallback"}},packs[1],human).FGS;
 assert.equal(mixed.menu,"人工");assert.equal(mixed.connect,packs[1].FGS.connect);assert.equal(mixed.extra,"fallback");
});

// Exercise the delivered Apps Script through doPost using its native service shapes.
function bridgeFixture() {
  const map=new Map(), properties=new Map([["key","key"],["book","book"]]);
  const letters=c=>String.fromCharCode(64+c);
  function range(name,r,c,h=1,w=1) {
    const g=(rr,cc)=>map.get(name+"!"+letters(cc)+rr)||cell("");
    const mat=f=>Array.from({length:h},(_,i)=>Array.from({length:w},(_,j)=>f(g(r+i,c+j))));
    const set=(v)=>map.set(name+"!"+letters(c)+r,cell(v));
    return {getValue:()=>g(r,c).value,getValues:()=>mat(v=>v.value),getFormulas:()=>mat(v=>v.formula?"=formula":""),
      getMergedRanges:()=>[],setValue:set,setRichTextValue:set};
  }
  const sheets=["角色卡","角色速查表"].map((name,i)=>({getSheetId:()=>i,getName:()=>name,getMaxRows:()=>200,getMaxColumns:()=>120,
    getRange:(a,c,h,w)=>typeof a==="string"?{...range(name,Number(a.match(/\d+/)[0]),a.charCodeAt()-64),
      getValue:()=>(map.get(name+"!"+a)||cell("")).value}:range(name,a,c,h,w)}));
  const p={getProperty:k=>properties.get(k)??null,setProperty:(k,v)=>properties.set(k,v),
    setProperties:obj=>Object.entries(obj).forEach(([k,v])=>properties.set(k,v)),getProperties:()=>Object.fromEntries(properties),
    deleteProperty:k=>properties.delete(k)};
  const book={getSheets:()=>sheets,getSheetByName:n=>sheets.find(s=>s.getName()===n)};
  const ctx=vm.createContext({PropertiesService:{getScriptProperties:()=>p},LockService:{getScriptLock:()=>({tryLock:()=>true,hasLock:()=>true,releaseLock(){}})},
    SpreadsheetApp:{openById:()=>book,flush(){},newRichTextValue:()=>({setText:v=>({build:()=>v})})},
    ContentService:{MimeType:{JSON:"JSON"},createTextOutput:body=>({setMimeType:()=>JSON.parse(body)})}});
  vm.runInContext(fs.readFileSync(new URL("../bridge/Code.gs",import.meta.url),"utf8"),ctx);
  const call=(op,args={})=>ctx.doPost({postData:{contents:JSON.stringify({version:1,key:"key",link:"a".repeat(32),gid:0,preset:true,op,...args})}});
  for(const [a,v] of Object.entries({A4:"角色名稱",I11:"加值",B12:"力量",B17:"魅力",F12:14,I12:2,B3:"Test"})) map.set("角色卡!"+a,cell(v));
  map.set("角色速查表!K14",cell("臨時生命"));map.set("角色速查表!K15",cell("目前生命"));
  return {call,map};
}
test("preset pairs both tabs, merges initial score and bonus, preserves sources and checks stale writes",()=>{
  const {call,map}=bridgeFixture();
  assert.equal(call("bind",{key:"wrong"}).error,"auth");assert.equal(call("bind").ok,true);
  assert.equal(call("bind",{link:"b".repeat(32)}).error,"claimed");
  const addresses=["I12","角色速查表!N15","AX12"];
  const read=()=>call("read",{addresses}).cells;
  assert.equal(read().I12.value,16);assert.equal(read().AX12.formula,true);
  const write=(address,expected,value)=>call("write",{addresses,writes:[{address,expected,value}]});
  assert.equal(write("I12",16,18).ok,true);assert.equal(map.get("角色卡!I12").value,4);assert.equal(read().I12.value,18);
  assert.equal(write("I12",16,20).error,"changed");assert.equal(write("AX12","",100).error,"changed");
  assert.equal(write("角色速查表!N15","",8).ok,true);assert.equal(map.get("角色速查表!N15").value,8);
  map.set("角色卡!I12",cell(4,true));assert.equal(write("I12",18,20).error,"changed");
  assert.equal(call("unbind").ok,true);assert.equal(call("read",{addresses}).error,"unpaired");
});
