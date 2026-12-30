export const join=words=>words.map((w,i)=>(i && !w.join?" ":"")+w.text).join("").trim();
export function speakerName(meeting,id) {
  if(meeting.names?.[id]) return meeting.names[id];
  if(typeof id==="number") return "گویندهٔ "+id.toLocaleString("fa-IR");
  return ({mic:"من",tab:"صدای تب",unknown:"نامشخص",overlap:"هم‌زمان",pending:"در حال تفکیک"})[id] || "نامشخص";
}
export function lineText(meeting,line) {
  return line.speaker ? speakerName(meeting,line.speaker)+" — "+line.text : line.text;
}

// The ASR and diarizer emit independent timelines. Retain words in memory so
// late speaker boundaries can split a single commit without losing a token.
export class Transcript {
  constructor(diarize=true,separateMic=false,limit=0) {
    this.diarize=diarize;
    this.separateMic=separateMic;
    this.singleRemote=diarize && separateMic && limit===2;
    this.cache=new WeakMap();
    this.blocks=[[],[]];
    this.segmentStart=[0,0];
    this.drafts=[[],[]];
    this.timeline=[];
    this.ids=new Map();
    this.through=0;
  }
  speech(event) {
    const i=event.channel;
    if(event.type==="boundary") {
      if(this.drafts[i].length) this.blocks[i].push(this.drafts[i]);
      this.drafts[i]=[];
      this.segmentStart[i]=this.blocks[i].length;
    } else if(event.type==="partial") {
      this.drafts[i]=[...event.open,...event.tail];
    } else if(event.type==="commit" || event.type==="replace") {
      this.drafts[i]=[];
      if(event.type==="replace") this.blocks[i].length=this.segmentStart[i];
      if(event.words.length) this.blocks[i].push(event.words);
    }
  }
  turns({turns,through}) {
    for(const turn of turns) {
      let speaker=turn.speaker;
      if(typeof speaker==="number") {
        if(!this.ids.has(speaker)) this.ids.set(speaker,this.ids.size+1);
        speaker=this.ids.get(speaker);
      }
      this.timeline.push({...turn,speaker});
    }
    this.through=through;
  }
  speaker(word,channel) {
    if(channel===1) return "mic";
    if(!this.diarize) return this.separateMic?"tab":null;
    if(this.singleRemote) return 1;
    const mid=((word.start||0)+(word.end??word.start??0))/2;
    if(mid>this.through) return "pending";
    // Find the closest voiced frame, tolerating slight differences in ASR timing.
    let lo=0,hi=this.timeline.length;
    while(lo<hi) {
      const m=(lo+hi)>>1;
      if(this.timeline[m].end<mid) lo=m+1;
      else hi=m;
    }
    const before=this.timeline[lo-1],after=this.timeline[lo];
    const left=before ? mid-before.end : Infinity;
    const right=after ? Math.max(0,after.start-mid) : Infinity;
    if(Math.min(left,right)>.85) return "unknown";
    return left<right ? before.speaker : after.speaker;
  }
  lines() {
    const lines=[];
    this.blocks.forEach((blocks,channel)=>{
      for(const words of blocks) {
        const cached=this.cache.get(words);
        if(cached) { lines.push(...cached); continue; }
        const offset=lines.length;
        let group=[],speaker;
        const flush=()=>{
          const text=join(group);
          if(text) lines.push({speaker,text,words:text.match(/\S+/gu).length,start:group[0].start||0});
          group=[];
        };
        for(const word of words) {
          const id=this.speaker(word,channel);
          if(group.length && (speaker!==id || word.start-group.at(-1).end>1.3)) flush();
          speaker=id;
          group.push(word);
          if(group.length>=36 || word.text.includes("\n")) flush();
        }
        flush();
        // Only committed blocks behind the speaker timeline are stable.
        const rendered=lines.slice(offset);
        if(!rendered.some(line=>line.speaker==="pending")) this.cache.set(words,rendered);
      }
    });
    return lines.sort((a,b)=>a.start-b.start);
  }
  draft() {
    return this.drafts.map((words,i)=>words.length ? (i?"من — ":"")+join(words):"").filter(Boolean).join("\n");
  }
  finish() {
    this.through=Infinity;
    this.drafts.forEach((words,i)=>{if(words.length) this.blocks[i].push(words);});
    return this.lines();
  }
}
