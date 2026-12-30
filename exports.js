import {speakerName} from "./transcript.js";

export const day = date=>new Date(date).toLocaleDateString("fa-IR",{day:"numeric",month:"long",year:"numeric"});
export const clock = date=>new Date(date).toLocaleTimeString("fa-IR",{hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
export function time(seconds) {
  return [Math.floor(seconds/3600), Math.floor(seconds/60)%60, Math.floor(seconds)%60]
    .map(n=>String(n).padStart(2,"0")).join(":");
}
export const duration = m=>time(m.samples/16000);
const mode=m=>m.online?"آنلاین":"حضوری";
const metadata=m=>[day(m.date),"ساعت شروع "+clock(m.date),"جلسهٔ "+mode(m),"مدت "+duration(m),m.complete?"":"ضبط ناتمام"].filter(Boolean);
const safe=s=>s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g,"").trim();
const md=s=>safe(s).replace(/[\r\n]+/g," ").replace(/([\\`*_{}[\]()<>#+!|~])/g,"\\$1");
export function markdown(meeting) {
  const parts=["# "+md(meeting.title),metadata(meeting).join(" · "),"## متن جلسه"];
  for (const {start,speaker,text} of meeting.lines) {
    const label=speaker?"**"+md(speakerName(meeting,speaker))+"**  ":"";
    parts.push(label+"`"+time(start)+"`  \n"+md(text));
  }
  return new Blob([parts.join("\n\n")+"\n"],{type:"text/markdown;charset=utf-8"});
}

// Load the OOXML packer only when the user asks for Word. No network calls.
export async function word(meeting) {
  const {Document,Packer,Paragraph,TextRun,HeadingLevel,Footer,PageNumber,AlignmentType}=await import("./vendor/docx.mjs");
  const ink="1D1845",indigo="4A35AF",gray="586481";
  const run=(text,size,color,bold=false,rtl=true)=>new TextRun({
    text:safe(text),font:"Arial",size,sizeComplexScript:size,bold,boldComplexScript:bold,
    color,rightToLeft:rtl,language:{value:"en-US",bidirectional:"fa-IR"}
  });
  const paragraph=(children,options={})=>new Paragraph({
    bidirectional:true,alignment:AlignmentType.START,children,spacing:{after:140,line:360},...options
  });
  const children=[
    paragraph([run(meeting.title,38,ink,true)],{heading:HeadingLevel.TITLE,keepNext:true}),
    paragraph([run(metadata(meeting).join("   •   "),22,gray)],{keepNext:true,spacing:{after:330},border:{bottom:{style:"single",space:10,size:8,color:"DEDDF6"}}}),
    paragraph([run("متن جلسه",30,indigo,true)],{heading:HeadingLevel.HEADING_1,keepNext:true})
  ];
  for (const {start,speaker,text} of meeting.lines) {
    const label=[];
    if(speaker) label.push(run(speakerName(meeting,speaker),23,indigo,true),new TextRun("     "));
    label.push(run(time(start),20,gray,false,false));
    children.push(paragraph(label,{keepNext:true,spacing:{before:120,after:60}}));
    children.push(paragraph([run(text,25,ink)],{widowControl:true}));
  }
  const footer=new Footer({children:[new Paragraph({alignment:AlignmentType.CENTER,children:[
    run("hibye",19,indigo,true,false),new TextRun({children:["    /    ",PageNumber.CURRENT],color:gray,size:18})
  ]})]});
  const document=new Document({
    creator:"hibye",title:safe(meeting.title),description:"متن جلسه",
    sections:[{properties:{page:{size:{width:11906,height:16838},margin:{top:1250,bottom:1250,left:1300,right:1300}}},
      footers:{default:footer},children}]
  });
  return Packer.toBlob(document);
}
