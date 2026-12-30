import {newer,packageUrl} from "./releases.js";

const $=id=>document.getElementById(id);
const fa=version=>version.replace(/^v/,"").replace(/\d/g,d=>"۰۱۲۳۴۵۶۷۸۹"[d]);
const dialog=$("updateDialog");
let release,checking=false;

function show(info) {
  release=info;
  const available=newer(info?.tag,chrome.runtime.getManifest().version);
  const ready=available && info.ready===true;
  const label=available?"نسخهٔ \u2066"+fa(info.tag)+"\u2069 های‌بای منتشر شده است.":"";
  $("releaseNotice").hidden=!available;
  $("releaseLabel").textContent=label+(info?.failed?" بررسی آخر ناموفق بود.":"");
  $("updates").classList.toggle("available",available);
  for(const id of ["getUpdate","downloadUpdate"]) {
    const link=$(id);
    link.hidden=!ready;
    if(ready) link.href=packageUrl(info.tag);
    else link.removeAttribute("href");
  }
  $("installHelp").textContent=ready?"راهنمای نصب":"جزئیات نسخه";
  let text=available ? label+(ready?"":" فایل نصب هنوز در دسترس نیست.") :
    info?.checked ? "نسخهٔ جدیدتری پیدا نشد." : "نسخه هنوز بررسی نشده است.";
  if(info?.failed) text=(available?text+" ":"")+"بررسی آخر ناموفق بود. اتصال به گیت‌هاب را بررسی کنید.";
  $("releaseState").textContent=checking?"در حال بررسی گیت‌هاب…":text;
  $("lastCheck").textContent=info?.checked ? "آخرین بررسی موفق "+new Date(info.checked).toLocaleString("fa-IR",
    {month:"long",day:"numeric",hour:"2-digit",minute:"2-digit"}) : "";
  $("checkUpdate").disabled=checking;
  $("checkUpdate").textContent=checking?"در حال بررسی…":info?.checked?"بررسی دوباره":"بررسی نسخه";
}

async function check() {
  if(checking) return;
  checking=true;
  show(release);
  let result;
  try { result=await chrome.runtime.sendMessage("check-release"); }
  catch { /* The worker might be restarting. Keep the last known release. */ }
  checking=false;
  show(result?.attempt ? result : {...release,failed:true});
}

function open(help) {
  $("installSteps").open=help || newer(release?.tag,chrome.runtime.getManifest().version);
  dialog.showModal();
  if(!help && $("autoUpdate").checked) check();
}

if(globalThis.chrome?.runtime?.id && chrome.storage?.local) {
  $("installedVersion").textContent=fa(chrome.runtime.getManifest().version);
  $("closeUpdate").onclick=()=>dialog.close();
  $("checkUpdate").onclick=check;
  $("updates").onclick=()=>open(false);
  $("installHelp").onclick=()=>open(true);
  $("downloadUpdate").onclick=()=>open(true);
  $("getUpdate").onclick=()=>{ $("installSteps").open=true; };
  $("autoUpdate").onchange=async event=>{
    const input=event.target;
    try { await chrome.storage.local.set({automatic:input.checked}); }
    catch {
      input.checked=!input.checked;
      $("releaseState").textContent="ذخیرهٔ تنظیمات ممکن نشد.";
    }
  };
  chrome.storage.onChanged.addListener((changes,area)=>{
    if(area!=="local") return;
    if(changes.release) show(changes.release.newValue);
    if(changes.automatic) $("autoUpdate").checked=changes.automatic.newValue!==false;
  });
  const state=await chrome.storage.local.get(["automatic","release"]).catch(()=>({}));
  $("autoUpdate").checked=state.automatic!==false;
  show(state.release);
  $("updates").hidden=false;
}
