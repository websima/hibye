const db = await new Promise((resolve,reject) => {
  const request = indexedDB.open("hamseda",1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore("meetings",{keyPath:"id"});
    request.result.createObjectStore("audio");
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
function transact(mode, fn) {
  return new Promise((resolve,reject) => {
    const tx = db.transaction(["meetings","audio"],mode);
    let result;
    try { result = fn(tx.objectStore("meetings"),tx.objectStore("audio")); }
    catch(error) { tx.abort(); reject(error); return; }
    tx.oncomplete = () => resolve(result?.result);
    tx.onabort = () => reject(tx.error);
  });
}
const range = id => IDBKeyRange.bound([id,0],[id,Number.MAX_SAFE_INTEGER]);
// Readers in other tabs may see a checkpoint before recording finishes.
// The same exclusive lock protects the entire recording and every later edit.
const prefix="hibye-meeting-";
const exclusive=(id,work)=>navigator.locks.request(prefix+id,{ifAvailable:true},token=>{
  if(!token) throw Error("این جلسه در تب دیگری در حال ضبط یا ویرایش است.");
  return work();
});
export async function lockedIds() {
  const {held}=await navigator.locks.query();
  return new Set(held.filter(l=>l.name.startsWith(prefix)).map(l=>l.name.slice(prefix.length)));
}
export function reserve(id) {
  return new Promise((resolve,reject)=>{
    const held=navigator.locks.request("hamseda-record",{ifAvailable:true},token=>{
      if(!token) throw Error("یک ضبط در تب دیگری باز است.");
      return exclusive(id,()=>new Promise(done=>{
        resolve({release:()=>{done();return held;},save:write});
      }));
    });
    held.catch(reject);
  });
}
export const list = () => transact("readonly",m => m.getAll());
export const read = id => exclusive(id,()=>transact("readonly",m=>m.get(id)));
const write = (meeting,chunk) => transact("readwrite",(m,a) => {
  // The encoder can emit a final frame without receiving more input samples.
  if (chunk) a.put(chunk,[meeting.id,meeting.audioBytes ?? meeting.samples]);
  m.put(meeting);
});
export const save = (meeting,chunk) => exclusive(meeting.id,()=>write(meeting,chunk));
export const remove = id => exclusive(id,()=>transact("readwrite",(m,a) => {
  m.delete(id);
  a.delete(range(id));
}));
export async function audio({id,format,audioBytes},tail=[]) {
  const memory=tail.length ? new Blob(tail,{type:"audio/mpeg"}) : null;
  if(memory && memory.size===audioBytes) return memory;
  let parts;
  try { parts=await transact("readonly",(_,a) => a.getAll(range(id))); }
  catch(error) {
    if(memory) return memory;
    throw error;
  }
  if(format==="mp3") return new Blob([...parts,...tail],{type:"audio/mpeg"});
  const size = parts.reduce((sum,p)=>sum+p.size,0);
  if(!size) return new Blob([],{type:"audio/wav"});
  const header = new DataView(new ArrayBuffer(44));
  const tag = (offset,s)=>[...s].forEach((ch,i)=>header.setUint8(offset+i,ch.charCodeAt(0)));
  tag(0,"RIFF"); tag(8,"WAVEfmt "); tag(36,"data");
  for (const [offset,n] of [[4,36+size],[16,16],[24,16000],[28,32000],[40,size]])
    header.setUint32(offset,n,true);
  for (const [offset,n] of [[20,1],[22,1],[32,2],[34,16]]) header.setUint16(offset,n,true);
  return new Blob([header,...parts],{type:"audio/wav"});
}
