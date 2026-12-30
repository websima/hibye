// Local labels from pyannote are valid within one 10 s window only. Match them
// across windows using the shared 4 s of audio and WeSpeaker voice embeddings.
import {env, InferenceSession, Tensor} from "./vendor/ort.wasm.min.mjs";
import {fbank} from "./fbank.js";

env.wasm.numThreads=1;
env.wasm.wasmPaths=new URL("vendor/",import.meta.url).href;
env.logLevel="error";
const rate=16000, size=10*rate, step=6*rate;
let segmenter, encoder, offset=0, filled=0, limit=0;
const buffer=new Float32Array(size);
const profiles=[];
let previous=[];
const normalize=a=>{
  const norm=Math.hypot(...a);
  if (!Number.isFinite(norm) || !norm) throw Error("Invalid speaker embedding");
  return a.map(x=>x/norm);
};
const cosine=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
async function run(session,pcm,shape) {
  const outputs=await session.run({[session.inputNames[0]]:new Tensor("float32",pcm,shape)});
  return outputs[session.outputNames[0]].data;
}
async function extract(samples) {
  const features=fbank(samples);
  const embedding=await run(encoder,features,[1,features.length/80,80]);
  return normalize(embedding);
}
function decode(scores) {
  // 0 is silence, 1..3 are local speakers, 4..6 are overlapping pairs.
  const labels=new Uint8Array(scores.length/7);
  let quiet=0;
  for (let i=0;i<labels.length;i++) {
    const start=270*i+226;
    if (start>=filled) break;
    let best=0;
    for(let k=1;k<7;k++) if(scores[7*i+k]>scores[7*i+best]) best=k;
    labels[i]=Math.min(4,best);
    // The segmenter can bridge a pause between two voices. Split only
    // sustained near-silence (12 frames, about 200 ms), not quiet syllables.
    const frame=buffer.subarray(start,Math.min(start+270,filled));
    quiet=frame.some(x=>Math.abs(x)>.0005) ? 0 : quiet+1;
    if(quiet>=12) labels.fill(0,i-11,i+1);
  }
  const ranges=[];
  for (let i=0;i<labels.length;i++) {
    const start=270*i+226, label=labels[i];
    if(start>=filled) break;
    const end=Math.min(start+270,filled);
    if (ranges.at(-1)?.label===label) ranges.at(-1).end=end;
    else ranges.push({label,start,end});
  }
  return ranges.filter(r=>r.label && r.end-r.start>=rate*.1);
}
async function assign(ranges) {
  // A local label can cover different voices across pauses. Once two
  // identities are known, recheck separate utterances against both.
  const groups=[];
  for(let label=1;label<=3;label++) {
    let group;
    for(const r of ranges.filter(r=>r.label===label)) {
      if(!group || (profiles.length>=2 && r.start-group.at(-1).end>=rate*.28)) {
        group=[];
        groups.push(group);
      }
      group.push(r);
    }
  }
  const candidates=[];
  for(const parts of groups) {
    const length=parts.reduce((s,r)=>s+r.end-r.start,0);
    const votes=new Map();
    for(const r of parts) for(const prev of previous) {
      const common=Math.min(prev.end,offset+r.end)-Math.max(prev.start,offset+r.start);
      if(common>0) votes.set(prev.id,(votes.get(prev.id)||0)+common);
    }
    const ranked=[...votes].sort((a,b)=>b[1]-a[1]);
    const [prior,shared]=ranked[0] || [0,0];
    const anchored=shared>=rate*.24 && shared>1.5*(ranked[1]?.[1]||0);
    let vec=null;
    // Already matched by overlap: a short repeated clip adds little information.
    const reuse=anchored && (length-shared<rate*.6 || profiles[prior-1].weight>=rate*5);
    if (!reuse && length>=rate*.48) {
      const clip=new Float32Array(length);
      let n=0;
      for (const r of parts) {
        clip.set(buffer.subarray(r.start,r.end),n);
        n+=r.end-r.start;
      }
      vec=await extract(clip.subarray(0,rate*5));
    }
    candidates.push({parts,vec,prior:anchored?prior:0,shared,length});
  }
  // Strong overlap is a more reliable anchor than a very short voice sample.
  candidates.sort((a,b)=>b.shared-a.shared || b.length-a.length);
  const used=new Set();
  for(const {parts,vec,prior,shared,length} of candidates) {
    let best=prior;
    const matches=vec ? profiles.map(p=>({id:p.id,score:cosine(vec,p.vec)}))
      .sort((a,b)=>b.score-a.score) : [];
    const closest=matches[0], alternative=matches.find(m=>!used.has(m.id));
    // Local labels sometimes split one voice. Prefer a different known voice
    // only when its embedding is also a plausible match.
    if (!best && closest) {
      const match=alternative && closest.score<.5 && closest.score-alternative.score<.12
        ? alternative : closest;
      if (match.score>=.30 || (limit && profiles.length>=limit)) best=match.id;
    }
    // Very short fragments can match existing people but cannot establish
    // another identity. In auto mode require more evidence after the first pair.
    const extra=!limit && profiles.length>=2;
    const minSeconds=!profiles.length ? .65 : extra ? 2.4 : limit ? .8 : 1.15;
    const room=!limit || profiles.length<limit;
    if (!best && vec && room && length>=rate*minSeconds && (!extra || closest.score<.22)) {
      best=profiles.length+1;
      profiles.push({id:best,vec,weight:Math.min(length,rate*5)});
    } else if (best && vec && length-shared>=rate && cosine(vec,profiles[best-1].vec)>.36) {
      const weight=Math.min(rate*5,length-shared);
      const profile=profiles[best-1], alpha=weight/(weight+profile.weight);
      profile.vec=normalize(profile.vec.map((x,i)=>x*(1-alpha)+vec[i]*alpha));
      profile.weight=Math.min(rate*20,profile.weight+weight);
    }
    if(!best && closest?.score>=.20) best=closest.id;
    if(!best && limit && profiles.length===limit && !vec) {
      const unused=profiles.filter(p=>!used.has(p.id));
      if(unused.length===1) best=unused[0].id;
    }
    if(best) used.add(best);
    for(const r of parts) r.id=best || "unknown";
  }
  return ranges.map(r=>({id:r.id || "overlap",start:r.start+offset,end:r.end+offset}));
}
async function analyze(final) {
  const from=offset+(offset?2*rate:0), through=offset+(final?filled:8*rate);
  if (through<=from) return;
  let spans=[];
  if(buffer.some(x=>Math.abs(x)>.0001)) {
    const scores=await run(segmenter,buffer,[1,1,size]);
    spans=await assign(decode(scores));
  }
  // Only committed overlap is authoritative. Re-evaluate the lookahead
  // with the next window, which has more of the new speaker's voice.
  previous=spans.filter(r=>typeof r.id==="number" && r.end>offset+step && r.start<through)
    .map(r=>({...r,end:Math.min(r.end,through)}));
  const turns=spans.filter(r=>r.start<through && r.end>from).map(r=>({
    speaker:r.id,start:Math.max(from,r.start)/rate,end:Math.min(through,r.end)/rate
  }));
  postMessage({type:"turns",turns,through:through/rate});
}
async function handle(data) {
  if (data.type==="init") {
    limit=data.limit;
    const open=name=>InferenceSession.create(new URL("vendor/"+name+".onnx",import.meta.url).href,
      {executionProviders:["wasm"]});
    segmenter=await open("segmentation");
    encoder=await open("speaker");
    postMessage({type:"ready"});
  } else if (data==="finish") {
    await analyze(true);
    postMessage({type:"done"});
    self.close();
  } else {
    let pos=0;
    while(pos<data.length) {
      const take=Math.min(data.length-pos,size-filled);
      buffer.set(data.subarray(pos,pos+take),filled);
      filled+=take; pos+=take;
      if(filled===size) {
        await analyze(false);
        offset+=step;
        buffer.copyWithin(0,step);
        filled-=step;
        buffer.fill(0,filled);
      }
    }
  }
}
let queue=Promise.resolve();
self.onmessage=({data})=>{
  queue=queue.then(()=>handle(data)).catch(error=>{
    postMessage({type:"error",message:String(error)});
    self.close();
  });
};
