import {latestRelease,newer} from "./releases.js";

const url = chrome.runtime.getURL("index.html");
chrome.action.onClicked.addListener(async () => {
  const [existing] = await chrome.runtime.getContexts({contextTypes:["TAB"],documentUrls:[url]});
  if (existing) {
    await chrome.windows.update(existing.windowId, {focused:true});
    await chrome.tabs.update(existing.tabId, {active:true});
  } else {
    await chrome.tabs.create({url});
  }
  check(false);
});

const alarm="hibye-release";
const interval=6*60;
const version=chrome.runtime.getManifest().version;
let pending;

async function badge(info) {
  const available=newer(info?.tag,version);
  if(available) await chrome.action.setBadgeBackgroundColor({color:"#5338d6"});
  await chrome.action.setBadgeText({text:available?"↑":""});
}

async function runCheck(release) {
  let info;
  try {
    const result=await latestRelease();
    const now=Date.now();
    info={...result,checked:now,attempt:now};
  } catch {
    // A temporary outage must not erase a known update or imply the app is current.
    info={...release,failed:true,attempt:Date.now()};
  }
  await chrome.storage.local.set({release:info});
  await badge(info);
  return info;
}

async function check(manual,scheduled=false) {
  const {automatic=true,release}=await chrome.storage.local.get(["automatic","release"]);
  const age=Date.now()-release?.attempt;
  // The recurring alarm may run just before a previous request's completion time.
  const minutes=release?.failed || scheduled ? 30 : interval;
  if(pending) return pending;
  if(!manual && (!automatic || (age>=0 && age<minutes*60000))) {
    await badge(release);
    return release;
  }
  pending=runCheck(release).finally(()=>{pending=null;});
  return pending;
}
async function schedule() {
  const {automatic=true}=await chrome.storage.local.get("automatic");
  if(!automatic) return chrome.alarms.clear(alarm);
  if(!await chrome.alarms.get(alarm)) chrome.alarms.create(alarm,{periodInMinutes:interval});
}

chrome.alarms.onAlarm.addListener(event=>{
  if(event.name===alarm) check(false,true);
});
chrome.runtime.onInstalled.addListener(()=>check(false));
chrome.runtime.onStartup.addListener(()=>check(false));
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==="local" && changes.automatic) {
    schedule();
    if(changes.automatic.newValue) check(false);
  }
});
chrome.runtime.onMessage.addListener((message,sender,respond)=>{
  if(sender.url!==url || message!=="check-release") return;
  check(true).then(respond,()=>respond({failed:true}));
  return true;
});
schedule();
