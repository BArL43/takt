// Keep the same half-open 30 fps clock as editor/timeline.py. The user can
// revisit any threshold without running the decoder a second time.
export const FPS=30;
export const thresholds=[-42,-35,-28];

export function readSilences(text,frames) {
  const pairs=[];
  let start;
  for(const [,event,value] of text.matchAll(/^lavfi\.silence_(start|end)=([\d.eE+-]+)/gm)) {
    if(event==='start') start=Number(value);
    else if(start!==undefined) {
      pairs.push([start,Number(value)]);
      start=undefined;
    }
  }
  // silencedetect has no following frame on which to attach a final end tag.
  if(start!==undefined && start<frames/FPS) pairs.push([start,frames/FPS]);
  return pairs;
}

export function planEdit({frames,audio,silences,peaks},{
  minimum_ms=800,padding_ms=200,threshold_db=-35,keep=[]
}={}) {
  const before=frames/FPS, merged=[], pauses=[];
  const quiet=silences[-42]||[];
  const ranges=audio?silences[threshold_db]:[];
  for(const [a,b] of [...ranges].sort(([x],[y])=>x-y)) {
    const start=Math.max(0,a), end=Math.min(before,b);
    if(start>=end) continue;
    const previous=merged.at(-1);
    if(previous && start<=previous[1]) previous[1]=Math.max(previous[1],end);
    else merged.push([start,end]);
  }
  // Tolerate only floating-point error at exact decimal frame boundaries.
  for(const [a,b] of merged) {
    if((b-a)*1000+1e-8<minimum_ms) continue;
    const first=a?Math.ceil((a+padding_ms/1000)*FPS-1e-9):0;
    const last=b<before?Math.floor((b-padding_ms/1000)*FPS+1e-9):frames;
    if(first>=last || last-first===frames) continue;
    const id_ms=Math.round(a*1000), end_ms=Math.round(b*1000);
    const sensitive=threshold_db!==-42 && !quiet.some(([x,y])=>x*1000<=id_ms+100 && y*1000>=end_ms-100);
    pauses.push({first,last,id_ms,end_ms,kept:keep.includes(id_ms),sensitive});
  }
  const cuts=pauses.filter(p=>!p.kept).map(p=>[p.first,p.last]);
  const length=cuts.reduce((n,[a,b])=>n-(b-a),frames);
  return {before,after:length/FPS,frames,fps:FPS,audio,peaks,pauses,ranges:cuts};
}

export function retime(cues,frames,cuts) {
  const project=seconds=>{
    const t=Math.min(frames*1000,Math.max(0,Math.round(seconds*1000)*FPS));
    let removed=0;
    for(const [first,last] of cuts) removed+=Math.max(0,Math.min(t,last*1000)-first*1000);
    return Math.round((t-removed)/FPS)/1000;
  };
  return cues.map(({start,end,text})=>({start:project(start),end:project(end),text}))
    .filter(c=>c.end>c.start);
}

// ASS uses centiseconds. Snap to the first visible video frame before flooring.
export function assTime(seconds) {
  const frame=Math.ceil((Math.round(seconds*1000)*FPS-FPS/2)/1000);
  const cs=Math.floor(frame*100/FPS);
  const pad=n=>String(n).padStart(2,'0');
  return '0:'+pad(Math.floor(cs/6000))+':'+pad(Math.floor(cs/100)%60)+'.'+pad(cs%100);
}

function lines(text,width) {
  return text.replaceAll('\\','＼').replaceAll('{','｛').replaceAll('}','｝')
    .split(/\r?\n/).flatMap(line=>{
      const parts=[];
      let row='';
      for(let word of line.trim().split(/\s+/u)) {
        if(row && row.length+1+word.length>width) { parts.push(row); row=''; }
        while(word.length>width) {
          const part=Array.from(word).slice(0,width).join('');
          parts.push(part);
          word=word.slice(part.length);
        }
        row+=(row?' ':'')+word;
      }
      if(row) parts.push(row);
      return parts;
    }).join('\\N');
}

export function track({title,style,title_seconds},cues) {
  const [font,bold,color,base]={
    sun:['Liberation Sans',-1,'64DEFF',66],
    mint:['Liberation Sans',-1,'B3F997',62],
    paper:['Liberation Serif',0,'F5FAFF',64]
  }[style];
  const size=base-(title.length>25?12:0);
  if(style==='mint') title=title.toUpperCase();
  let width=size>55?10:12;
  if(title.split(/\s+/).every(w=>w.length<=width)) width=19;
  const until=title_seconds?assTime(title_seconds):'1:00:00.00';
  const rows=[
    '[Script Info]','ScriptType: v4.00+','PlayResX: 720','PlayResY: 1280',
    'ScaledBorderAndShadow: yes','WrapStyle: 0','[V4+ Styles]',
    'Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding',
    'Style: Head,'+font+','+size+',&H00000000,&H00000000,&H00'+color+',&H00'+color+','+bold+',0,0,0,100,100,0,0,3,14,0,8,55,55,146,1',
    'Style: Sub,Liberation Sans,46,&H00000000,&H00000000,&H00FFFFFF,&H00FFFFFF,-1,0,0,0,100,100,0,0,3,9,0,2,54,54,236,1',
    '[Events]','Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text',
    'Dialogue: 0,0:00:00.00,'+until+',Head,,0,0,0,,'+lines(title,width)
  ];
  for(const {start,end,text} of cues) {
    const width=text.split(/\s+/).some(w=>w.length>15)?15:26;
    rows.push('Dialogue: 1,'+assTime(start)+','+assTime(end)+',Sub,,0,0,0,,'+lines(text,width));
  }
  return rows.join('\n')+'\n';
}
