import {parseCues,serializeCues} from '../cues.js';
import {FPS,thresholds,planEdit,retime,readSilences,track} from './plan.js';

const sampleRate=48000, block=sampleRate/FPS, maxSeconds=120;
const videoClock='fps='+FPS+':start_time=0';
const audioClock='aresample='+sampleRate+':async=1:first_pts=0:min_hard_comp=0.005';
const input=['-hide_banner','-nostats','-xerror','-progress','pipe:1','-stats_period','0.3',
  '-protocol_whitelist','file','-format_whitelist','mov,mp4,m4a,3gp,3g2,mj2,matroska,webm',
  '-threads','1','-i','input','-map','0:V:0'];

function run(core,args,progress,total=0) {
  let frames=0;
  core.setLogger(({type,message})=>{
    if(type!=='stdout') return;
    const parsed=message.match(/^frame=(\d+)$/);
    if(!parsed) return;
    frames=Number(parsed[1]);
    if(total) progress({stage:'encoding',frames,total});
  });
  core.setTimeout(360000);
  const status=core.exec(...input,...args);
  if(status!==0 || !frames) throw Error(total
    ? 'Не удалось собрать MP4. Попробуйте более короткий ролик или меньшее разрешение.'
    : 'Не удалось прочитать видео. Проверьте файл или выберите MP4 с кодеком H.264.');
  return frames;
}

function peaksFrom(text,frames) {
  const values=Array.from(text.matchAll(/^lavfi\.astats\.Overall\.Peak_level=(\S+)/gm),
    ([,n])=>n==='-inf'?-Infinity:Number(n)).slice(0,frames);
  if(values.length!==frames || values.some(Number.isNaN)) throw Error('Не удалось прочитать звуковую дорожку.');
  const max=Math.max(...values);
  return values.map(n=>max < -80 ? 0 : Math.round(100*10**((n-max)/40)));
}

export function analyze(core,progress) {
  progress({stage:'analyzing'});
  // In this build stderr drops filter instance names. Capture per-frame metadata
  // into one in-memory file per threshold and remove the tags between detectors.
  const audioFilter=[audioClock,'apad=whole_len='+(maxSeconds+1)*sampleRate,'ametadata=mode=delete'];
  for(const db of thresholds) {
    audioFilter.push('silencedetect=n='+db+'dB:d=0.4','ametadata=print:file=db'+db+'.txt','ametadata=mode=delete');
  }
  audioFilter.push('asetnsamples=n='+block,
    'astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=Peak_level',
    'ametadata=print:key=lavfi.astats.Overall.Peak_level:file=levels.txt');
  const frames=run(core,['-map','0:a:0?','-t',String(maxSeconds+1),'-vf',videoClock,
    '-af',audioFilter.join(','),'-f','null','-'],progress);
  if(frames>FPS*maxSeconds) throw Error('Выберите видео длительностью до 2 минут.');
  const read=name=>core.FS.readFile(name,{encoding:'utf8'});
  const audio=core.FS.readdir('.').includes('levels.txt'), silences={};
  if(audio) for(const db of thresholds) silences[db]=readSilences(read('db'+db+'.txt'),frames);
  return {frames,audio,peaks:audio?peaksFrom(read('levels.txt'),frames):[],silences};
}

function framing({layout,position}) {
  const crop="crop='min(iw,ih*9/16/sar)':'min(ih,iw*16/9*sar)'";
  if(layout==='crop') {
    const offset=Math.max(0,Math.min(100,Math.round(position))) / 100;
    return crop+':(iw-ow)*'+offset+':(ih-oh)*'+offset+',scale=720:1280,setsar=1';
  }
  return 'split=2[bg][fg];[bg]'+crop+',scale=180:320,setsar=1,gblur=sigma=12,scale=720:1280[matte];'+
    "[fg]scale='min(720,2*round(640*dar))':'min(1280,2*round(360/dar))',setsar=1[subject];"+
    '[matte][subject]overlay=(W-w)/2:(H-h)/2,setsar=1';
}

export function encode(core,options,progress) {
  const {analysis,trim,pauses,srt}=options;
  const {audio,frames}=analysis;
  const ranges=trim?planEdit(analysis,pauses).ranges:[];
  const total=ranges.reduce((n,[first,last])=>n-(last-first),frames);
  const mapped=retime(srt?parseCues(srt):[],frames,ranges);
  core.FS.writeFile('text.ass',new TextEncoder().encode(track(options,mapped)));
  const remove=ranges.map(([a,b])=>'between(n,'+a+','+(b-1)+')').join('+')||'0';
  const keep="'not("+remove+")'";
  const vf=[videoClock,'select='+keep,'setpts=N/('+FPS+'*TB)',framing(options),
    'ass=text.ass:fontsdir=/fonts','format=yuv420p'].join(',');
  const args=['-vf',vf,'-c:v','libx264','-threads','1','-preset','ultrafast','-crf','21'];
  if(audio) {
    const af=[audioClock,'apad=whole_len='+frames*block,'atrim=end_sample='+frames*block,
      'asetnsamples=n='+block+':p=1','aselect='+keep,'asetpts=N/SR/TB'].join(',');
    args.push('-map','0:a:0','-af',af,'-c:a','aac','-b:a','128k','-ac','2');
  }
  args.push('-map_metadata','-1','-map_chapters','-1','-movflags','+faststart','result.mp4');
  progress({stage:'encoding',frames:0,total});
  const count=run(core,args,progress,total);
  if(count!==total) throw Error('Длительность результата не совпала с планом. Выберите другой исходник.');
  const bytes=core.FS.readFile('result.mp4');
  if(!bytes.byteLength) throw Error('Файл MP4 пуст. Повторите сборку.');
  return {bytes,subtitles:mapped.length?serializeCues(mapped):null,before:frames/FPS,
    after:total/FPS,audio,ranges,cuts:ranges.length,cues:mapped.length};
}
