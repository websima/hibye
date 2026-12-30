// Inputs are mono and sample-aligned. Keep browser and local audio independent
// for speech recognition, mixing only the archived MP3. Output remains silent.
class Capture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.buffers=Array.from({length:options.numberOfInputs},()=>new Float32Array(2048));
    this.size=0;
    this.active=true;
    this.port.onmessage=({data})=>{
      this.active=data==="resume";
      if (!this.active && this.size) this.flush();
      if (data==="pause") this.port.postMessage("paused");
      if (data==="end") this.port.postMessage("ended");
    };
  }
  flush() {
    const channels=this.buffers.map(b=>b.slice(0,this.size));
    this.size=0;
    this.port.postMessage(channels,channels.map(c=>c.buffer));
  }
  process(inputs,outputs) {
    if (!this.active) return true;
    const frames=outputs[0][0].length;
    for(let i=0;i<this.buffers.length;i++) {
      const input=inputs[i][0];
      if(input) this.buffers[i].set(input,this.size);
      else this.buffers[i].fill(0,this.size,this.size+frames);
    }
    this.size+=frames;
    if (this.size===this.buffers[0].length) this.flush();
    return true;
  }
}
registerProcessor("capture",Capture);
