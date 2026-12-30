// WeSpeaker input: 80 mean-normalized Kaldi log-mel bands, 25 ms windows at 16 kHz.
const N=512, frame=400, hop=160, bands=80;
const windowing=Float64Array.from({length:frame},(_,i)=>.54-.46*Math.cos(2*Math.PI*i/(frame-1)));
const twiddle=Array.from({length:N/2},(_,i)=>[Math.cos(2*Math.PI*i/N),-Math.sin(2*Math.PI*i/N)]);
const reversed=Uint16Array.from({length:N},(_,i)=>{
  let n=0;
  for (let k=1;k<N;k*=2) {n=2*n+(i&1);i>>=1;}
  return n;
});
const mel=hz=>1127*Math.log1p(hz/700);
const filters=Array.from({length:bands},(_,i)=>{
  const weights=[];
  for (let k=1;k<N/2;k++) {
    const x=(mel(k*16000/N)-mel(20))*(bands+1)/(mel(8000)-mel(20));
    const weight=1-Math.abs(x-i-1);
    if (weight>0) weights.push([k,weight]);
  }
  return weights;
});
function power(re,im) {
  for (let half=1;half<N;half*=2) {
    for(let i=0;i<N;i+=2*half) for(let j=0;j<half;j++) {
      const [c,s]=twiddle[j*N/(2*half)], a=i+j, b=a+half;
      const r=re[b]*c-im[b]*s, v=re[b]*s+im[b]*c;
      re[b]=re[a]-r; im[b]=im[a]-v;
      re[a]+=r; im[a]+=v;
    }
  }
  for(let i=0;i<N/2;i++) re[i]=re[i]*re[i]+im[i]*im[i];
}
export function fbank(pcm) {
  const count=1+Math.floor((pcm.length-frame)/hop);
  const out=new Float32Array(count*bands),sum=new Float64Array(bands);
  const re=new Float64Array(N),im=new Float64Array(N);
  for(let t=0;t<count;t++) {
    const start=t*hop;
    let mean=0;
    for(let j=0;j<frame;j++) mean+=pcm[start+j];
    mean/=frame;
    re.fill(0); im.fill(0);
    let prev=pcm[start]-mean;
    for(let j=0;j<frame;j++) {
      const x=pcm[start+j]-mean;
      re[reversed[j]]=(x-.97*prev)*32768*windowing[j];
      prev=x;
    }
    power(re,im);
    for(let b=0;b<bands;b++) {
      let energy=0;
      for(const [k,w] of filters[b]) energy+=re[k]*w;
      const value=Math.log(Math.max(energy,1.1920929e-7));
      sum[b]+=value;
      out[t*bands+b]=value;
    }
  }
  for(let i=0;i<out.length;i++) out[i]-=sum[i%bands]/count;
  return out;
}
