// Adapted from the TinyASR WebAssembly demo, Apache-2.0. See vendor/NOTICE.txt.
let api, model;
const sessions=[];
const rate=16000;
const decoder = new TextDecoder();
function stringAt(ptr) {
  if (!ptr) return "";
  const data = new Uint8Array(api.memory.buffer);
  const end = data.indexOf(0, ptr);
  if (end < 0) throw Error("Invalid TinyASR response");
  return decoder.decode(data.subarray(ptr, end));
}
function withBytes(bytes, use) {
  const ptr = api.tinyasr_alloc(bytes.byteLength);
  try {
    new Uint8Array(api.memory.buffer, ptr, bytes.byteLength).set(bytes);
    return use(ptr, bytes.byteLength);
  } finally { api.tinyasr_dealloc(ptr, bytes.byteLength); }
}
async function load(name) {
  const res = await fetch("vendor/" + name);
  if (!res.ok) throw Error(name);
  if (!name.endsWith(".gz")) return res.arrayBuffer();
  const stream = res.body.pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
async function engine() {
  const fast=await load("tinyasr-relaxed.wasm").catch(()=>null);
  return fast && WebAssembly.validate(fast) ? fast : load("tinyasr.wasm");
}
async function init(count) {
  const [wasm, weights, vad] = await Promise.all([
    engine(), load("fa.tzf.gz"), load("silero_vad.onnx.gz")
  ]);
  const {instance} = await WebAssembly.instantiate(wasm, {env:{now:()=>performance.now()/1000}});
  api = instance.exports;
  withBytes(new Uint8Array(512), (err,n) => {
    model = withBytes(weights, (a,na) => withBytes(vad, (v,nv) =>
      api.tinyasr_load(a,na,v,nv,err,n)));
    if (!model) throw Error(stringAt(err) || "Model load failed");
  });
  for(let i=0;i<count;i++) sessions.push(openSession(0));
  postMessage({type:"ready"});
}
function openSession(offset) {
  const handle=withBytes(new Uint8Array(512), (err,n) => {
    const ptr=withBytes(new TextEncoder().encode("fa\0"), lang =>
      api.tinyasr_session_new(model,lang,api.tinyasr_clock(),4,1,err,n));
    if (!ptr) throw Error(stringAt(err) || "Session failed");
    return ptr;
  });
  return {handle,offset,samples:0,quiet:0};
}
function events(ptr,channel) {
  const offset=sessions[channel].offset/rate;
  for (const event of JSON.parse(stringAt(ptr))) {
    for (const words of [event.words,event.open,event.tail]) {
      if (!words || !offset) continue;
      for (const word of words) {
        if (word.start!=null) word.start+=offset;
        if (word.end!=null) word.end+=offset;
      }
    }
    postMessage({...event,channel});
  }
}
function finishSession({handle},channel) {
  events(api.tinyasr_session_finish(handle),channel);
  api.tinyasr_session_free(handle);
}
function push(pcm,channel) {
  const session=sessions[channel];
  withBytes(new Uint8Array(pcm.buffer,pcm.byteOffset,pcm.byteLength),
    ptr=>events(api.tinyasr_session_push(session.handle,ptr,pcm.length),channel));
  session.samples+=pcm.length;
  // Bound TinyASR's retained PCM per channel. Prefer a gap between utterances.
  if (session.samples<rate*300) return;
  let energy=0;
  for (const x of pcm) energy+=x*x;
  session.quiet=energy<pcm.length*.006**2 ? session.quiet+pcm.length : 0;
  if (session.quiet<rate*.35 && session.samples<rate*420) return;
  finishSession(session,channel);
  postMessage({type:"boundary",channel});
  sessions[channel]=openSession(session.offset+session.samples);
}
function fail(error) {
  postMessage({type:"error", message:String(error)});
  self.close();
}
self.onmessage = ({data}) => {
  try {
    if (data.type === "init") return init(data.count).catch(fail);
    if (data === "finish") {
      sessions.forEach(finishSession);
      postMessage({type:"done"});
      self.close();
    } else {
      data.forEach(push);
    }
  } catch (error) { fail(error); }
};
