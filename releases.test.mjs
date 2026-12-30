// Run with node --test releases.test.mjs. No network or browser session required.
import {test} from "node:test";
import assert from "node:assert/strict";
import {latestRelease,newer,packageUrl} from "./releases.js";
import {readFile} from "node:fs/promises";

const manifest=JSON.parse(await readFile(new URL("manifest.json",import.meta.url)));
const endpoint="https://api.github.com/repos/websima/hibye/releases/latest";
const release={draft:false,prerelease:false,tag_name:"v2.10.0",assets:[{
  name:"hibye-2.10.0.zip",state:"uploaded",size:72000000,
  browser_download_url:"https://github.com/websima/hibye/releases/download/v2.10.0/hibye-2.10.0.zip"
}]};

test("Chrome versions are compared numerically with implicit trailing zeros",()=>{
  for(const [a,b] of [["v1.10.0","1.9.9"],["v2.0.0","1.99.0"],["1.5.0.1","1.5.0"]]) {
    assert.ok(newer(a,b));
    assert.ok(!newer(b,a));
  }
  assert.ok(!newer("v1.5.0","1.5.0.0"));
  for(const tag of [undefined,null,"v1.5.0-rc1","v02.0","v0.0","v1.65536","v2.0.0/x","//other","v1.2.3.4.5"]) {
    assert.ok(!newer(tag,"1.0"));
    assert.equal(packageUrl(tag),null);
  }
});

test("only the exact uploaded binary may be offered, never a remote URL from metadata",async t=>{
  let payload=release;
  t.mock.method(globalThis,"fetch",async (url,options)=>{
    assert.equal(url,endpoint);
    assert.equal(options.credentials,"omit");
    assert.equal(options.referrerPolicy,"no-referrer");
    assert.equal(options.redirect,"error");
    assert.equal(options.body,undefined);
    assert.ok(options.signal);
    return Response.json(payload);
  });
  assert.deepEqual(await latestRelease(),{tag:release.tag_name,ready:true});
  assert.equal(packageUrl(release.tag_name),release.assets[0].browser_download_url);
  for(const wrong of [{state:"new"},{size:0},{name:"other.zip"},{browser_download_url:"https://example.com/hibye.zip"}]) {
    payload={...release,assets:[{...release.assets[0],...wrong}]};
    assert.equal((await latestRelease()).ready,false);
  }
  for(const invalid of [{draft:true},{prerelease:true},{assets:null},{assets:[null]},
    {assets:[{...release.assets[0],size:true}]},{assets:[{...release.assets[0],size:"500"}]},{tag_name:"v5.0-beta"}]) {
    payload={...release,...invalid};
    await assert.rejects(latestRelease);
  }
});

test("worker handles installation, cache, scheduling, manual checks and offline recovery",async t=>{
  const event=()=>({addListener(fn){this.fire=fn;}});
  let badge,alarm,count=0,fail=false;
  const state={},changed=event();
  const url="chrome-extension://test/index.html";
  const chrome={
    runtime:{getURL:()=>url,getManifest:()=>manifest,onInstalled:event(),onStartup:event(),onMessage:event()},
    action:{onClicked:event(),setBadgeText:async o=>{badge=o.text;},setBadgeBackgroundColor:async()=>{}},
    alarms:{onAlarm:event(),get:async()=>alarm,create:(name,opts)=>{alarm={name,...opts};},clear:()=>{alarm=null;}},
    storage:{onChanged:changed,local:{get:async()=>({...state}),set:async values=>Object.assign(state,values)}}
  };
  globalThis.chrome=chrome;
  t.after(()=>delete globalThis.chrome);
  t.mock.method(globalThis,"fetch",async()=>{
    count++;
    if(fail) return new Response("",{status:403});
    return Response.json(release);
  });
  await import("./background.js");
  await chrome.runtime.onInstalled.fire();
  assert.equal(alarm.periodInMinutes,360);
  assert.equal(state.release.ready,true);
  assert.ok(badge);
  await chrome.runtime.onStartup.fire();
  assert.equal(count,1);
  state.release.attempt-=360*60000-1000;
  chrome.alarms.onAlarm.fire(alarm);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(count,2);
  state.automatic=false;
  changed.fire({automatic:{newValue:false}},"local");
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(alarm,null);
  state.release.attempt=0;
  await chrome.runtime.onStartup.fire();
  assert.equal(count,2);
  const manual=()=>new Promise(resolve=>assert.equal(chrome.runtime.onMessage.fire("check-release",{url},resolve),true));
  fail=true;
  const [one,two]=await Promise.all([manual(),manual()]);
  assert.equal(count,3);
  assert.deepEqual(one,two);
  assert.equal(one.failed,true);
  assert.equal(one.tag,release.tag_name);
  assert.ok(badge);
  fail=false;
  t.mock.method(globalThis,"fetch",async()=>Response.json({...release,tag_name:"v"+manifest.version,assets:[]}));
  assert.equal((await manual()).failed,undefined);
  assert.equal(badge,"");
});
