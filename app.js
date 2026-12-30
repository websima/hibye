import {markdown,word,time,day,clock,duration} from "./exports.js";
import {visualizer} from "./visualizer.js";
import {Transcript,speakerName,lineText} from "./transcript.js";
import {Recorder} from "./recorder.js";
import {AudioArchive,compressWav} from "./audio.js";
import * as db from "./storage.js";

const $ = id=>document.getElementById(id);
$("year").textContent=new Date().getFullYear();
$("diarize").checked=localStorage.getItem("auto-speakers")!=="off";
$("speakerLimit").value=localStorage.getItem("speaker-limit")||"0";
$("speakerLimit").onchange=()=>{
  localStorage.setItem("speaker-limit",$("speakerLimit").value);
  render();
};
$("includeMic").onchange=()=>render();
$("diarize").onchange=()=>{
  localStorage.setItem("auto-speakers",$("diarize").checked?"on":"off");
  render();
};
const wave=visualizer($("wave"));
const fa = n => n.toLocaleString("fa-IR");
const fullText = ()=>meeting.lines.map(l=>lineText(meeting,l)).join("\n");
const mode = m=>m.online ? (m.mic ? "صدای تب و میکروفون" : "فقط صدای تب") : "میکروفون";
const active = ()=>["recording","paused"].includes(state);
const busy = ()=>active() || state==="preparing" || state==="finishing";
let transcript, meeting, historyList=[], state="idle", recorder, archive, draft="", audioUrl, audioBlob;
let converting=false;
let savedSamples=0, storageFailed=false, reservation, toastTimeout, lastSound=0;
let writes=Promise.resolve(), unsavedAudio=[], recovery=false, partialAudio=false;
let lockedIds=new Set();
const updates=new BroadcastChannel("hibye-archive");
function warn(text="") {
  $("alert").hidden = !text;
  $("alert").textContent = text;
}
function toast(text) {
  $("toast").textContent=text;
  $("toast").hidden=false;
  clearTimeout(toastTimeout);
  toastTimeout=setTimeout(()=>$("toast").hidden=true,2400);
}
function download(ext,href,title=meeting.title) {
  const link=document.createElement("a");
  link.download=title.replace(/[\\/:*?"<>|]/g,"-")+"."+ext;
  link.href=href;
  link.click();
}
function resetAudio() {
  $("player").pause();
  $("player").removeAttribute("src");
  $("player").load();
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl=audioBlob=null;
  partialAudio=false;
}
function leaveMeeting(action) {
  if(busy() || state==="opening") return;
  if(!recovery) return action();
  const dialog=$("leaveRecovery");
  dialog.returnValue="";
  dialog.onclose=()=>{ if(dialog.returnValue==="leave") action(); };
  dialog.showModal();
}
function newMeeting() {
  if (busy()) return;
  resetAudio();
  recovery=false;
  unsavedAudio=[];
  state="idle";
  meeting={id:crypto.randomUUID(),title:"جلسهٔ جدید",date:Date.now(),online:$("online").ariaPressed==="true",
    mic:true,samples:0,lines:[],names:{},complete:false};
  draft="";
  $("name").value=meeting.title;
  $("query").value="";
  warn();
  render();

}
function renderHistory() {
  $("count").textContent=fa(historyList.length);
  $("filter").hidden=!historyList.length;
  const key=$("query").value.trim().toLowerCase();
  const found=historyList.filter(m=>m.title.toLowerCase().includes(key) ||
    m.lines.some(l=>lineText(m,l).toLowerCase().includes(key)));
  $("archive").replaceChildren();
  $("noHistory").hidden=found.length>0;
  $("noHistory").querySelector("p").textContent=key ? "جلسه‌ای با این عبارت پیدا نشد." : "هنوز جلسه‌ای ضبط نکرده‌اید.";
  for (const item of found) {
    const button=document.createElement("button");
    const title=document.createElement("b"), detail=document.createElement("small"), length=document.createElement("small");
    title.textContent=item.title;
    detail.textContent=day(item.date)+"  ·  ساعت "+clock(item.date);
    const locked=lockedIds.has(item.id);
    length.textContent="مدت "+duration(item)+(locked?"  ·  در حال استفاده":item.complete?"":"  ·  ناقص");
    button.append(title,detail,length);
    button.classList.toggle("selected",item.id===meeting.id);
    button.disabled=busy() || state==="opening" || locked;
    button.onclick=()=>leaveMeeting(()=>openArchived(item.id));
    $("archive").append(button);
  }
}
async function refresh() {
  const [items,held]=await Promise.all([db.list(),db.lockedIds().catch(()=>new Set())]);
  lockedIds=held;
  historyList=items.sort((a,b)=>b.date-a.date);
  renderHistory();
}
async function openArchived(id) {
  const previous=state;
  state="opening";
  render();
  try {
    // Re-read under the meeting lock, even if the sidebar is stale.
    const item=await db.read(id);
    if(!item) throw Error("این جلسه دیگر در آرشیو نیست.");
    unsavedAudio=[];
    await openMeeting(item);
  } catch {
    state=previous;
    render();
    toast("جلسه در دسترس نیست یا در تب دیگری در حال ضبط است.");
  }
}
async function openMeeting(item,recover=false) {
  resetAudio();
  recovery=recover;
  warn();
  meeting=item;
  for(const line of meeting.lines) if(line.speaker==="pending") line.speaker="unknown";
  state="opening";
  draft="";
  $("name").value=meeting.title;
  render();
  try {
    audioBlob=await db.audio(item,recovery ? unsavedAudio : []);
    const expected=item.format==="mp3" ? item.audioBytes : 44+item.samples*2;
    partialAudio=Number.isSafeInteger(expected) && audioBlob.size!==expected;
    if(partialAudio || !audioBlob.size) item.complete=false;
    if(audioBlob.size) {
      audioUrl=URL.createObjectURL(audioBlob);
      $("player").src=audioUrl;
    }
    if (!audioUrl) warn("صدایی برای پخش یا دانلود در دسترس نیست.");
    else if (partialAudio) warn("صدای جلسه ناقص است. زمان‌های متن با فایل موجود مطابقت ندارند.");
    else if (item.audioError) warn("تکمیل MP3 ممکن نشد. ممکن است انتهای صدا در فایل نباشد.");
    else if (item.textError) warn("تبدیل گفتار کامل نشد. صدای ذخیره‌شده را می‌توانید پخش یا دانلود کنید.");
    else if (item.speakerError) warn("تفکیک خودکار کامل نشد. گویندهٔ هر بند را با کلیک روی برچسب آن مشخص کنید.");
    else if (!item.complete) warn("ضبط کامل نشد. آخرین بخش ذخیره‌شده در دسترس است.");
  } catch { warn("خواندن صدای ذخیره‌شده ممکن نشد."); }
  if(recovery) {
    const message=!audioUrl ? "صدا در دسترس نیست. پیش از بستن صفحه، متن موجود را ذخیره کنید." :
      partialAudio ? "فقط بخش پایانی صدا بازیابی شد. ابتدای جلسه در این فایل نیست. پیش از بستن صفحه، فایل و متن را دانلود کنید." :
      "ذخیره در مرورگر کامل نشد. پیش از تغییر جلسه یا بستن صفحه، صدا و متن را دانلود کنید.";
    warn(message+(item.audioError && audioUrl ? " ممکن است چند لحظهٔ آخر صدا در فایل نباشد." : ""));
  }
  state="saved";
  render();
}
function render() {
  const saved=state==="saved" || state==="opening", locked=busy() || state==="opening";
  document.title=active() ? (state==="paused"?"مکث":"🔴 ضبط")+" | "+meeting.title : "hibye | "+meeting.title;
  $("date").textContent=day(meeting.date)+(["idle","preparing"].includes(state)?"":"  ·  ساعت "+clock(meeting.date));
  $("timer").textContent=duration(meeting);
  $("settings").hidden=$("console").hidden=saved;
  $("savedInfo").hidden=$("playback").hidden=!saved;
  $("local").hidden=!meeting.online || locked;
  $("source").hidden=!locked;
  $("source").textContent=mode(meeting);
  $("savedMode").textContent=(meeting.online?"آنلاین":"حضوری")+"  ·  "+mode(meeting)+"  ·  "+duration(meeting);
  $("online").ariaPressed=String(meeting.online);
  $("room").ariaPressed=String(!meeting.online);
  for (const id of ["online","room","includeMic","diarize","speakerLimit","new","delete","name"]) $(id).disabled=locked;
  if(recovery) $("delete").disabled=$("name").disabled=true;
  $("limitField").hidden=!$("diarize").checked;
  $("wav").hidden=meeting.format==="mp3";
  $("wav").disabled=!audioUrl;
  $("mp3").disabled=!audioUrl || converting;
  $("notice").hidden=saved;
  $("start").hidden=state!=="idle";
  $("pause").hidden=$("stop").hidden=!active();
  $("pause").textContent=state==="paused"?"ادامه":"مکث";
  wave.setState(state);
  $("console").classList.toggle("live",state==="recording");
  $("status").textContent={idle:"آمادهٔ ضبط",preparing:"در حال آماده‌سازی…",recording:"در حال ضبط",
    paused:"ضبط متوقف است",finishing:"در حال تکمیل متن…"}[state]||"";
  $("saving").textContent=recovery?"ذخیرهٔ ناقص":saved?"ذخیره‌شده در مرورگر":active()?"ذخیرهٔ خودکار روی دستگاه":"";
  $("hint").textContent=partialAudio?"زمان‌های متن مربوط به کل جلسه‌اند. برای پخش بخش بازیابی‌شده از پخش‌کننده استفاده کنید.":
    saved && !audioUrl?"پخش صدا در دسترس نیست.":
    saved?"برای پخش از هر بخش، روی زمان کنار متن بزنید.":
    state==="finishing"?(meeting.diarize?"در حال تکمیل متن و تفکیک گویندگان…":"در حال تکمیل متن…"):
    state==="paused"?"تا زدن دکمهٔ ادامه، صدا و متن جدیدی ذخیره نمی‌شود.":
    active()?"برای پایان ضبط به این تب برگردید و «پایان» را بزنید.":
    meeting.online?"پس از شروع، تب جلسه را انتخاب کنید و «Share tab audio» را روشن بگذارید.":
    "دسترسی به میکروفون را بدهید و دستگاه را نزدیک شرکت‌کنندگان قرار دهید.";
  if(state==="idle" && $("diarize").checked && meeting.online && $("includeMic").checked && Number($("speakerLimit").value)) {
    $("hint").textContent+=" خودتان هم در تعداد نفرات حساب می‌شوید.";
  }
  $("emptyTitle").textContent=saved?"گفتاری تشخیص داده نشد":active()?"در انتظار گفتار فارسی…":"متن زندهٔ جلسه";
  $("emptyDetail").textContent=saved?"می‌توانید صدای جلسه را پخش و بررسی کنید.":active()?
    "پس از تشخیص گفتار، متن اینجا نمایش داده می‌شود.":"با شروع ضبط، گفتار فارسی اینجا نوشته می‌شود.";
  renderTranscript(true);
  renderHistory();
}
let wordCount=0;
function renderTranscript(rebuild=false) {
  const box=$("transcript");
  const follow=box.scrollHeight-box.scrollTop-box.clientHeight<60;
  if (rebuild) {
    const ids=speakerIds();
    $("speakers").hidden=meeting.diarize===false || (!meeting.lines.length && !busy());
    $("speakerCount").textContent=ids.length ? fa(ids.length)+" گوینده" : "تفکیک گویندگان";
    $("speakerTip").textContent=busy() ? (transcript?.singleRemote?"میکروفون شما و صدای طرف مقابل جداگانه ثبت می‌شوند.":"برچسب‌ها با چند ثانیه تأخیر اضافه می‌شوند.") :
      "برای تغییر نام یا اصلاح یک بخش، روی برچسب گوینده بزنید.";
    const list=$("lines");
    let offset=0;
    if(busy()) {
      // Keep stable nodes while the recognizers append or refine later lines.
      while(offset<meeting.lines.length && list.children[offset]?.sourceLine===meeting.lines[offset]) offset++;
    }
    while(list.childElementCount>offset) list.lastChild.remove();
    const fragment=document.createDocumentFragment();
    for (let i=offset;i<meeting.lines.length;i++) {
      const line=meeting.lines[i];
      const row=document.createElement("div"), stamp=document.createElement("button"), body=document.createElement("span");
      row.className="line";
      row.sourceLine=line;
      stamp.textContent=time(line.start);
      stamp.disabled=!audioUrl || partialAudio;
      stamp.onclick=()=>{
        $("player").currentTime=line.start;
        $("player").play().catch(()=>warn("پخش ممکن نشد. فایل صدا را دانلود کنید."));
      };
      body.textContent=line.text;
      const tag=document.createElement("button");
      tag.className="speaker";
      tag.dataset.tone=typeof line.speaker==="number" ? (line.speaker-1)%5 : line.speaker || "unknown";
      tag.textContent=speakerName(meeting,line.speaker);
      tag.disabled=state!=="saved" || meeting.diarize===false || recovery;
      tag.hidden=meeting.diarize===false && !line.speaker;
      tag.title=meeting.diarize===false?"":"ویرایش گوینده";
      tag.onclick=()=>editSpeaker(line);
      const content=document.createElement("div");
      content.append(tag,body);
      row.append(stamp,content);
      fragment.append(row);
    }
    list.append(fragment);
    wordCount=meeting.lines.reduce((sum,l)=>sum+(l.words??l.text.match(/\S+/gu)?.length??0),0);
  }
  $("draft").textContent=draft;
  $("empty").hidden=!!(meeting.lines.length||draft);
  $("copy").disabled=$("md").disabled=!meeting.lines.length;
  $("docx").disabled=!meeting.lines.length || exporting;
  $("words").textContent=fa(wordCount+(draft.match(/\S+/gu)?.length||0))+" واژه";
  if (follow && busy()) box.scrollTop=box.scrollHeight;
  else if (!busy() && rebuild) box.scrollTop=0;
}
function speakerIds() {
  return [...new Set(meeting.lines.map(l=>l.speaker).filter(id=>id==="mic" || typeof id==="number"))];
}
function editSpeaker(line) {
  const who=$("who"), name=$("speakerName"), dialog=$("speakerEditor");
  const ids=speakerIds();
  const original=line.speaker || "unknown";
  const choices=[...ids,"unknown","overlap","new"];
  $("quote").textContent=line.text;
  who.replaceChildren();
  choices.forEach(id=>who.add(new Option(id==="new"?"＋ گویندهٔ جدید":speakerName(meeting,id),id)));
  who.value=String(original);
  const selected=()=>choices[who.selectedIndex];
  who.onchange=()=>{
    const id=selected(), editable=id==="new" || ids.includes(id);
    $("merge").checked=false;
    $("mergeField").hidden=!(ids.includes(original) && ids.includes(id) && id!==original);
    $("mergeLabel").textContent="همهٔ گفته‌های «"+speakerName(meeting,original)+"» را به «"+speakerName(meeting,id)+"» منتقل کن";
    name.hidden=$("nameLabel").hidden=!editable;
    name.value=id==="new" ? "" : speakerName(meeting,id);
    name.required=editable;
    name.setCustomValidity("");
    $("editHint").textContent=!$("mergeField").hidden ? "برای اصلاح فقط همین بخش، تیک را نزنید. ادغام همهٔ گفته‌ها قابل بازگشت نیست." :
      id==="new" ? "گویندهٔ جدید فقط به این بخش نسبت داده می‌شود." :
      editable ? "انتخاب گوینده فقط این بخش را تغییر می‌دهد. تغییر نام روی همهٔ گفته‌های او اعمال می‌شود." :
      "فقط برچسب همین بخش تغییر می‌کند.";
  };
  name.oninput=()=>name.setCustomValidity("");
  who.onchange();
  $("cancelEdit").onclick=()=>dialog.close();
  $("editForm").onsubmit=async e=>{
    e.preventDefault();
    let id=selected();
    if(id==="new") id=1+Math.max(0,...ids.filter(n=>typeof n==="number"),...Object.keys(meeting.names||{}).map(Number).filter(Number.isFinite));
    const label=name.value.trim();
    if(!name.hidden && (!label || ids.some(n=>n!==id && speakerName(meeting,n)===label))) {
      name.setCustomValidity("نام غیرتکراری وارد کنید یا گویندهٔ موجود را انتخاب کنید.");
      name.reportValidity();
      return;
    }
    const merge=!$("mergeField").hidden && $("merge").checked;
    const updated={...meeting,names:{...meeting.names},
      lines:meeting.lines.map(l=>l===line || (merge && l.speaker===original) ? {...l,speaker:id} : l)};
    if(merge) delete updated.names[original];
    if (!name.hidden) updated.names[id]=label;
    const pos=$("transcript").scrollTop;
    try {
      await db.save(updated);
      dialog.close();
      if(meeting.id===updated.id) {
        meeting=updated;
        renderTranscript(true);
        $("transcript").scrollTop=pos;
      }
      await refresh();
      toast("گوینده ذخیره شد");
    } catch {dialog.close();warn("تغییر گوینده ذخیره نشد.");}
  };
  dialog.showModal();
  if(!name.hidden) name.select();
}
function onWords(event) {
  transcript.speech(event);
  const updated=transcript.draft();
  const rebuild=event.type!=="partial";
  if(!rebuild && draft===updated) return;
  draft=updated;
  if(rebuild) meeting.lines=transcript.lines();
  renderTranscript(rebuild);
  if(rebuild && state==="paused") persist();
}
function onTurns(data) {
  transcript.turns(data);
  meeting.lines=transcript.lines();
  renderTranscript(true);
  if(state==="paused") persist();
}
function onPacket(pcm) {
  let peak;
  try { peak=archive.write(pcm); }
  catch(error) {
    console.error(error);
    meeting.audioError=true;
    if(active()) finish("فشرده‌سازی صدا متوقف شد. بخش‌های ذخیره‌شده را بررسی کنید.");
    return;
  }
  wave.push(peak);
  if (peak>0.001) lastSound=meeting.samples;
  if (state==="recording" && meeting.samples-lastSound>16000*12) {
    $("hint").textContent="صدایی دریافت نمی‌شود. میکروفون و پخش صدای تب را بررسی کنید.";
  } else if (state==="recording" && $("hint").textContent.startsWith("صدایی")) {
    $("hint").textContent="برای پایان ضبط به این تب برگردید و «پایان» را بزنید.";
  }
  meeting.samples+=pcm.length;
  $("timer").textContent=duration(meeting);
  if (meeting.samples-savedSamples>=48000) persist();
}
function persist(finalAudio=false) {
  // Detach first. A failed flush must never be attempted a second time.
  const current=archive;
  if(finalAudio) archive=null;
  let part;
  try { part=current?.take(finalAudio); }
  catch(error) {
    if(!finalAudio) throw error;
    console.error(error);
    meeting.audioError=true;
    meeting.complete=false;
    part=current.drain();
  }
  if(current) meeting.audioBytes=current.bytes;
  const firstSave=savedSamples===0 && meeting.samples>0;
  savedSamples=meeting.samples;
  const snapshot={...meeting};
  // Keep failed writes and all later bytes in order for immediate download.
  writes=writes.then(async()=>{
    if(!storageFailed) {
      try {
        await reservation.save(snapshot,part);
        if(firstSave) updates.postMessage("refresh");
        return;
      }
      catch {
        try { await reservation.save(snapshot,part); return; }
        catch {
          storageFailed=true;
          const message="ذخیره‌سازی ممکن نشد. فضای دستگاه را بررسی کنید.";
          warn(message);
          if(active()) finish(message);
        }
      }
    }
    if(part) unsavedAudio.push(part);
  });
  return writes;
}
async function start() {
  if (state!=="idle") return;
  warn();
  state="preparing";
  meeting.diarize=$("diarize").checked;
  meeting.limit=meeting.diarize ? Number($("speakerLimit").value) : 0;
  meeting.format="mp3";
  meeting.mic=!meeting.online || $("includeMic").checked;
  const originalTitle=meeting.title;
  render();
  try {
    // The picker must open in the click handler, before yielding user activation.
    transcript=new Transcript(meeting.diarize,meeting.online && meeting.mic,meeting.limit);
    meeting.speakerError=false;
    meeting.textError=false;
    recorder=new Recorder({packet:onPacket,words:onWords,lost:finish,turns:onTurns,paused:()=>persist(),captured:ended=>{
      if(!ended) meeting.audioError=true;
      return persist(true);
    },textFailed:()=>{
      meeting.textError=true;
      warn("تبدیل گفتار متوقف شد. ضبط صدا همچنان ادامه دارد.");
    },unavailable:()=>{
      meeting.speakerError=true;
      onTurns({turns:[],through:Infinity});
      warn("تفکیک گویندگان در دسترس نیست. ضبط صدا و متن ادامه دارد.");
    }});
    // Settle both requests so a late tab grant is always released on failure.
    // The microphone is never opened until both locks have been granted.
    const tab=meeting.online ? recorder.selectTab() : null;
    const [lock,choice]=await Promise.allSettled([db.reserve(meeting.id),tab]);
    if(lock.status==="rejected") throw Error("شروع ضبط ممکن نشد. ضبط در تب دیگر و مجوزهای مرورگر را بررسی کنید.");
    reservation=lock.value;
    if(choice.status==="rejected") throw choice.reason;
    await recorder.prepare(meeting.online,meeting.mic,meeting.diarize,meeting.limit);
    archive=new AudioArchive();
    savedSamples=0;
    storageFailed=false;
    unsavedAudio=[];
    lastSound=0;

    meeting.date=Date.now();
    if (meeting.title==="جلسهٔ جدید") {
      meeting.title="جلسهٔ "+(meeting.online?"آنلاین":"حضوری")+" "+clock(meeting.date);
      $("name").value=meeting.title;
    }
    recorder.start();
    state="recording";
    render();

  } catch (e) {
    meeting.title=originalTitle;
    $("name").value=originalTitle;
    recorder?.dispose();
    await reservation?.release();
    reservation=null;
    state="idle";
    render();
    warn(({NotAllowedError:"دسترسی لغو شد. اجازهٔ میکروفون یا اشتراک صدای تب را بررسی کنید.",
      NotFoundError:"میکروفون پیدا نشد. ورودی صدا را بررسی کنید.",
      NotReadableError:"دسترسی به منبع صدا ممکن نشد. تنظیمات مرورگر و سیستم را بررسی کنید."})[e.name]||e.message);
  }
}
async function finish(reason="") {
  if (!active()) return;
  state="finishing";
  render();
  try {
    try { await recorder.stop(); }
    catch(e) { reason=e.message; }
    finally { recorder.dispose(); }
    meeting.lines=transcript.finish();
    meeting.complete=!recorder.failed && !storageFailed && !meeting.audioError && !reason;
    await persist(!!archive);
  } catch(error) {
    console.error(error);
    meeting.complete=false;
    reason="پایان ضبط کامل نشد. بخش‌های ذخیره‌شده را بررسی کنید.";
  } finally {
    archive=transcript=null;
    draft="";
    await reservation?.release();
    reservation=null;
    updates.postMessage("refresh");
  }
  try {
    if(storageFailed) await openMeeting(meeting,true);
    else {
      await refresh();
      await openMeeting(historyList.find(m=>m.id===meeting.id) || meeting);
    }
  } catch {state="saved";render();warn("باز کردن فایل ذخیره‌شده ممکن نشد.");}
  if (!storageFailed && reason && audioUrl) warn(reason);
}
$("start").onclick=start;
$("stop").onclick=()=>finish();
$("pause").onclick=()=>{
  const paused=state==="recording";
  state=paused?"paused":"recording";
  recorder.pause(paused);
  render();
};
$("new").onclick=()=>leaveMeeting(()=>{newMeeting();$("name").select();});
$("online").onclick=()=>{meeting.online=true;render();};
$("room").onclick=()=>{meeting.online=false;render();};
$("query").oninput=renderHistory;
$("name").onfocus=()=>$("name").select();
$("name").onkeydown=e=>{if(e.key==="Enter") $("name").blur();};
$("name").onchange=async()=>{
  meeting.title=$("name").value.trim()||meeting.title;
  $("name").value=meeting.title;
  if (state==="saved") {
    try {await db.save(meeting);renderHistory();}
    catch {warn("تغییر عنوان ذخیره نشد.");}
  }
};
$("copy").onclick=async()=>{
  try {await navigator.clipboard.writeText(fullText());toast("متن کپی شد");}
  catch {warn("اجازهٔ کپی داده نشد. از خروجی Word یا Markdown استفاده کنید.");}
};
let exporting=false;
async function saveTranscript(format) {
  const snapshot={...meeting};
  if(!snapshot.lines.length) return;
  if(format==="docx") {
    exporting=true;
    $("docx").disabled=true;
    $("docx").setAttribute("aria-busy","true");
  }
  try {
    const blob=format==="md" ? markdown(snapshot) : await word(snapshot);
    const url=URL.createObjectURL(blob);
    download(format,url,snapshot.title);
    setTimeout(()=>URL.revokeObjectURL(url),60000);
  } catch(error) {
    console.error(error);
    warn("ساخت فایل ممکن نشد. دوباره تلاش کنید.");
  } finally {
    if(format==="docx") {
      exporting=false;
      $("docx").removeAttribute("aria-busy");
      $("docx").disabled=!meeting.lines.length;
    }
  }
}
$("md").onclick=()=>saveTranscript("md");
$("docx").onclick=()=>saveTranscript("docx");
$("wav").onclick=()=>download("wav",audioUrl);
$("mp3").onclick=async()=>{
  if(meeting.format==="mp3") return download("mp3",audioUrl);
  const title=meeting.title;
  converting=$("mp3").disabled=true;
  try {
    const result=await compressWav(audioBlob,percent=>{
      $("mp3Label").textContent="تبدیل به MP3 · "+fa(percent)+"٪";
    });
    const url=URL.createObjectURL(result);
    download("mp3",url,title);
    setTimeout(()=>URL.revokeObjectURL(url),60000);
  } catch {
    warn("ساخت MP3 ممکن نشد. فایل WAV اصلی در دسترس است.");
  } finally {
    converting=false;
    $("mp3").disabled=!audioUrl;
    $("mp3Label").textContent="دانلود MP3";
  }
};
$("delete").onclick=()=>{ $("confirm").returnValue="";$("confirm").showModal(); };
$("confirm").onclose=async()=>{
  if ($("confirm").returnValue!=="delete") return;
  try {await db.remove(meeting.id);await refresh();newMeeting();toast("جلسه حذف شد");}
  catch {warn("حذف جلسه انجام نشد.");}
};
window.addEventListener("beforeunload",e=>{
  if (busy() || recovery || converting) {e.preventDefault();e.returnValue=true;}
});
function refreshIdle() {
  if(!busy() && !recovery && state!=="opening") refresh().catch(()=>warn("آرشیو در دسترس نیست."));
}
window.addEventListener("focus",refreshIdle);
updates.onmessage=refreshIdle;
newMeeting();
await refresh();
