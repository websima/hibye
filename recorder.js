export class Recorder {
  constructor(callbacks) {
    this.callbacks = callbacks;
    this.streams = [];
    this.context = new AudioContext({sampleRate:16000});
    this.context.resume().catch(()=>{});
  }
  async selectTab() {
    // Use the browser's picker. Discard the mandatory video track immediately.
    const controller=window.CaptureController ? new CaptureController() : undefined;
    controller?.setFocusBehavior("no-focus-change");
    const tab = await navigator.mediaDevices.getDisplayMedia({
      controller,
      video:{displaySurface:"browser"}, audio:{suppressLocalAudioPlayback:false,echoCancellation:false,noiseSuppression:false,autoGainControl:false},
      selfBrowserSurface:"exclude",systemAudio:"exclude",surfaceSwitching:"exclude",
      monitorTypeSurfaces:"exclude"
    });
    this.streams.push(tab);
    const surface = tab.getVideoTracks()[0]?.getSettings().displaySurface;
    tab.getVideoTracks().forEach(track=>track.stop());
    if (surface !== "browser" || !tab.getAudioTracks().length) {
      throw Error("تب مرورگر را انتخاب کنید و گزینهٔ اشتراک صدای تب (Share tab audio) را روشن کنید.");
    }
  }
  async prepare(online, mic, diarize=true, limit=0) {
    if (mic) this.streams.push(await navigator.mediaDevices.getUserMedia({
      audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}
    }));
    this.tracks = this.streams.flatMap(s=>s.getAudioTracks());
    await this.context.audioWorklet.addModule("capture.js");
    this.worker = new Worker("recognizer.js");
    this.finished = new Promise(resolve=>{ this.resolveFinish=resolve; });
    await new Promise((resolve,reject) => {
      let ready = false;
      const timer = setTimeout(()=>reject(Error("آماده‌سازی مدل بیش از حد طول کشید.")),30000);
      const fail = message => {
        clearTimeout(timer);
        console.error(message);
        const reason = "تبدیل گفتار متوقف شد. فایل‌های مدل فارسی افزونه را بررسی کنید.";
        if (!ready) reject(Error(reason));
        else if (!this.failed) {
          this.failed = true;
          this.worker.terminate();
          this.resolveFinish();
          this.callbacks.textFailed();
        }
      };
      this.worker.onerror = e=>fail(e.message);
      this.worker.onmessage = ({data})=>{
        if (data.type==="ready") {
          clearTimeout(timer);
          ready = true;
          resolve();
        } else if (data.type==="error") fail(data.message);
        else if (data.type==="done") this.resolveFinish();
        else this.callbacks.words(data);
      };
      this.worker.postMessage({type:"init",count:this.streams.length});
    });
    if (this.tracks.some(t=>t.readyState!=="live")) throw Error("منبع صدا در دسترس نیست. دوباره تلاش کنید.");
    if (this.context.state!=="running") await this.context.resume();
    // A one-to-one call already has separate, sample-aligned voice channels.
    const primaryLimit=limit && online && mic ? limit-1 : limit;
    if (diarize && primaryLimit!==1) this.startDiarization(primaryLimit);
    this.node = new AudioWorkletNode(this.context,"capture",{
      numberOfInputs:this.streams.length,channelCount:1,channelCountMode:"explicit",outputChannelCount:[1]
    });
    this.flushed = new Promise(resolve=>{ this.resolveFlush = resolve; });
    this.node.port.onmessage = ({data})=>{
      if (data==="ended") return this.resolveFlush(true);
      if (data==="paused") return this.callbacks.paused();
      const [primary,mic]=data;
      const mixed=mic ? primary.map((v,i)=>.6*(v+mic[i])) : primary;
      this.callbacks.packet(mixed);
      this.diarizer?.postMessage(primary);
      if (!this.failed) this.worker.postMessage(data,data.map(c=>c.buffer));
    };
    this.node.onprocessorerror = ()=>this.callbacks.lost("پردازش صدا متوقف شد.");
    this.sources = this.streams.map(s=>this.context.createMediaStreamSource(new MediaStream(s.getAudioTracks())));
  }
  startDiarization(limit) {
    this.diarized=new Promise(resolve=>{this.resolveDiarization=resolve;});
    try {
      this.diarizer=new Worker("diarize.js",{type:"module"});
      this.diarizer.onerror=e=>this.failDiarization(e.message);
      this.diarizer.onmessage=({data})=>{
        if(data.type==="turns") this.callbacks.turns(data);
        if(data.type==="error") this.failDiarization(data.message);
        if(data.type==="done") this.resolveDiarization();
      };
      this.diarizer.postMessage({type:"init",limit});
    } catch (error) { this.failDiarization(error); }
  }
  failDiarization(error) {
    console.error(error);
    this.diarizer?.terminate();
    this.diarizer=null;
    this.resolveDiarization();
    this.callbacks.unavailable();
  }
  start() {
    this.tracks.forEach(t=>{ t.onended = ()=>this.callbacks.lost("ارتباط با منبع صدا قطع شد. ضبط به پایان رسید."); });
    this.sources.forEach((s,i)=>s.connect(this.node,0,i));
    this.node.connect(this.context.destination);
  }
  pause(paused) {
    this.node.port.postMessage(paused ? "pause" : "resume");
    this.tracks.forEach(t=>{t.enabled = !paused;});
  }
  release() {
    for (const stream of this.streams) {
      for (const track of stream.getTracks()) {
        track.onended = null;
        track.stop();
      }
    }
    if (this.context.state!=="closed") this.context.close().catch(()=>{});
  }
  async stop() {
    this.node.port.postMessage("end");
    let flushTimer;
    const ended=await Promise.race([this.flushed,new Promise(resolve=>{
      flushTimer=setTimeout(()=>resolve(false),1500);
    })]);
    clearTimeout(flushTimer);
    this.node.port.close();
    this.release();
    // Save the final audio frames before waiting for either model to catch up.
    await this.callbacks.captured(ended);
    this.diarizer?.postMessage("finish");
    if (!this.failed) this.worker.postMessage("finish");
    await Promise.race([this.finished, new Promise((_,reject)=>
      setTimeout(()=>reject(Error("زمان تکمیل متن تمام شد. متن ممکن است ناقص باشد.")),30000))]);
    if (!this.diarized) return;
    let timer;
    await Promise.race([this.diarized,new Promise(resolve=>{
      timer=setTimeout(()=>{this.failDiarization("Speaker analysis timed out");resolve();},30000);
    })]);
    clearTimeout(timer);
  }
  dispose() {
    this.diarizer?.terminate();
    this.release();
    this.worker?.terminate();
  }
}
