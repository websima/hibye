export function visualizer(canvas) {
  const ctx=canvas.getContext("2d"), w=canvas.width, h=canvas.height;
  const reduce=matchMedia("(prefers-reduced-motion: reduce)");
  // Build each contour once. Recording only changes the scale of the three layers.
  const layers=[
    ["#299aff",14,1.3,2.1,1],["#bd78ff",12,-1.2,2.8,.87],["#61dbff",19,-2.4,1.8,.56]
  ].map(([color,freq,phase,spread,height])=>{
    const gradient=ctx.createLinearGradient(0,0,w,0);
    for(const [pos,alpha] of [[0,"00"],[.12,"cc"],[.27,"ff"],[.73,"ff"],[.88,"cc"],[1,"00"]])
      gradient.addColorStop(pos,color+alpha);
    const paths=Array.from({length:24},(_,j)=>{
      const path=new Path2D(), t=j/23;
      for(let i=0;i<=150;i++) {
        const x=i/150, a=x-.5;
        const y=Math.sin(a*freq+phase+t*spread)*height*(.73+.27*Math.cos(8*a+4*t))+
          .18*Math.sin(a*25-1.6*t+phase);
        path.lineTo(x*w,h*.39*Math.sin(Math.PI*x)**2*y);
      }
      return path;
    });
    return {gradient,paths};
  });
  let live=false, frame, last=0, energy=0, target=0;
  function paint(now=0) {
    ctx.clearRect(0,0,w,h);
    layers.forEach(({gradient,paths},i)=>{
      const scale=now ? .12+energy*(.74+.13*Math.sin(now*.004+i*2)) : 1;
      ctx.save();
      ctx.translate(0,h/2);
      ctx.scale(1,scale);
      ctx.globalCompositeOperation="screen";
      ctx.strokeStyle=gradient;
      paths.forEach((path,j)=>{
        ctx.lineWidth=(j===0?2.8:1.55)/Math.sqrt(scale);
        ctx.globalAlpha=j===0?.85:.25+.25*j/23;
        ctx.stroke(path);
      });
      ctx.restore();
    });
  }
  function draw(now) {
    frame=requestAnimationFrame(draw);
    if(now-last<40) return;
    last=now;
    energy+=(target-energy)*(target>energy?.5:.23);
    paint(now);
  }
  function sync() {
    cancelAnimationFrame(frame);
    if(!live || document.hidden) return;
    if(reduce.matches) paint();
    else frame=requestAnimationFrame(draw);
  }
  document.addEventListener("visibilitychange",sync);
  reduce.addEventListener("change",sync);
  return {
    setState(state) {
      live=state==="recording";
      if(state==="idle" || state==="preparing") {
        target=energy=0;
        paint();
      }
      sync();
    },
    push(peak) {
      target=Math.min(1,1.4*Math.sqrt(peak));
    }
  };
}
