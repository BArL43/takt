// Hosted adapter for the shared editor. No user data is sent to a server.
import {planEdit} from './online/plan.js';
import {trial} from './online/trial.js';
export {trial};
export const replan=async(analysis,settings)=>planEdit(analysis,settings);
export const fileAvailable=async url=>url.startsWith('blob:');

const examples=new WeakMap();
let cachedEngine;

// Fetch the unmodified, pinned npm files only on first use. The second mirror
// must satisfy the same integrity checks. Never import unverified script text.
const packagePath='/@ffmpeg/core@0.12.10/dist/esm/ffmpeg-core.';
const hashes={
  js:'sha384-9KlAmgHu5wDqdgQvFhQGZOtKdCwGcMppDhM/kBkUpZ5LS7KGuAHbE+NgtJQEf84i',
  wasm:'sha384-U1VDhkPYrM3wTCT4/vjSpSsKqG/UjljYrYCI4hBSJ02svbCkxuCi6U6u/peg5vpW'
};

async function download(ext,signal) {
  for(const mirror of ['https://cdn.jsdelivr.net/npm','https://unpkg.com']) {
    const attempt=new AbortController();
    const cancel=()=>attempt.abort();
    signal.throwIfAborted();
    signal.addEventListener('abort',cancel);
    const timeout=setTimeout(cancel,90000);
    try {
      const response=await fetch(mirror+packagePath+ext,{integrity:hashes[ext],
        credentials:'omit',referrerPolicy:'no-referrer',signal:attempt.signal});
      if(response.ok) return await response.blob();
    } catch { signal.throwIfAborted(); }
    finally { clearTimeout(timeout); signal.removeEventListener('abort',cancel); }
  }
  throw Error('Не удалось загрузить FFmpeg. Проверьте интернет и повторите попытку.');
}

async function engine(signal,progress) {
  if(!cachedEngine) {
    progress({stage:'loading'});
    const [script,binary]=await Promise.all([download('js',signal),download('wasm',signal)]);
    cachedEngine={script:script.slice(0,script.size,'text/javascript'),binary};
  }
  return cachedEngine;
}

async function getFont(name,signal) {
  const response=await fetch(new URL('./online/'+name,import.meta.url),{signal});
  if(!response.ok) throw Error('Не удалось загрузить шрифт. Проверьте интернет и повторите сборку.');
  return [name,await response.blob()];
}

async function processFile(options,source,signal,progress) {
  if(!globalThis.WebAssembly || !globalThis.Worker || !globalThis.isSecureContext) {
    throw Error('Откройте редактор по HTTPS в браузере с поддержкой WebAssembly.');
  }
  const files=await engine(signal,progress);
  const fonts=[];
  if(options.action!=='analyze') {
    fonts.push(await getFont('LiberationSans-Bold.ttf',signal));
    if(options.style==='paper') fonts.push(await getFont('LiberationSerif-Regular.ttf',signal));
  }
  signal.throwIfAborted();
  progress({stage:options.action==='analyze'?'analyzing':'preparing'});
  const worker=new Worker(new URL('./online/worker.js',import.meta.url),{type:'module'});
  let timeout,stop;
  try {
    return await new Promise((resolve,reject)=>{
      stop=()=>reject(Error('Обработка отменена.'));
      signal.addEventListener('abort',stop);
      timeout=setTimeout(()=>reject(Error('Сборка заняла больше шести минут. Выберите ролик покороче.')),365000);
      worker.onerror=()=>reject(Error('Не удалось запустить обработку. Обновите страницу и проверьте соединение.'));
      worker.onmessage=({data})=>{
        if(data.progress) progress(data.progress);
        else if(data.error) reject(Error(data.error));
        else resolve(data.result);
      };
      worker.postMessage({options,source,engine:files,fonts});
    });
  } finally {
    worker.terminate();
    signal.removeEventListener('abort',stop);
    clearTimeout(timeout);
  }
}

// Do not debit a trial if the browser cannot open the result or its video
// dimensions/duration disagree with the edit plan.
async function verify(url,seconds,signal) {
  const video=document.createElement('video');
  video.preload='metadata';
  video.muted=true;
  video.playsInline=true;
  let timeout,fail;
  try {
    await new Promise((resolve,reject)=>{
      fail=()=>reject(Error('Не удалось открыть готовый MP4. Пробный экспорт сохранён.'));
      video.onloadedmetadata=()=>{
        if(video.videoWidth===720 && video.videoHeight===1280 && Math.abs(video.duration-seconds)<.12) resolve();
        else fail();
      };
      video.onerror=fail;
      timeout=setTimeout(fail,15000);
      signal.addEventListener('abort',fail);
      video.src=url;
    });
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort',fail);
    video.onloadedmetadata=video.onerror=null;
    video.removeAttribute('src');
    video.load();
  }
}

export class Task {
  constructor(onProgress) {
    this.onProgress=onProgress;
    this.controller=new AbortController();
  }

  get cancelled() { return this.controller.signal.aborted; }
  cancel() { if(!this.committing) this.controller.abort(); }

  async run(options,source) {
    const {signal}=this.controller;
    signal.throwIfAborted();
    if(options.action==='analyze') {
      this.url=examples.get(source) || await processFile(options,source,signal,this.onProgress);
      return planEdit(this.url);
    }
    return trial.render(async()=>{
      const {bytes,subtitles,...result}=await processFile(options,source,signal,this.onProgress);
      signal.throwIfAborted();
      result.video=URL.createObjectURL(new Blob([bytes],{type:'video/mp4'}));
      try {
        if(subtitles) result.subtitles=URL.createObjectURL(new Blob([subtitles],{type:'text/plain;charset=utf-8'}));
        this.onProgress({stage:'checking'});
        await verify(result.video,result.after,signal);
        signal.throwIfAborted();
        this.committing=true;
        this.onProgress({stage:'saving'});
        await trial.commit();
        return result;
      } catch(e) {
        URL.revokeObjectURL(result.video);
        if(result.subtitles) URL.revokeObjectURL(result.subtitles);
        throw e;
      }
    });
  }
}

export async function exampleFiles(speech) {
  const title=speech?'Джеймс об учёбе':'Выше облаков';
  const base=speech?'/real-speech/before.':'/example/source.';
  async function get(ext) {
    const r=await fetch(base+ext);
    if(!r.ok) throw Error('Пример недоступен. Загрузите своё видео.');
    return new File([await r.blob()],title+'.'+ext,{type:ext==='mp4'?'video/mp4':'text/plain'});
  }
  // Only these two immutable built-in files have precomputed measurements.
  // Every user file (including one with the same name) goes through FFmpeg.
  const [file,srt,measurements]=await Promise.all([get('mp4'),get('srt'),
    fetch(new URL('./online/examples.json',import.meta.url)).then(r=>r.json())]);
  examples.set(file,measurements[Number(speech)]);
  return {title,file,srt,example:true};
}
