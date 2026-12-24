// Only the local adapter speaks HTTP. Jobs return their result in the upload response.
export const trial=null;

async function request(url, method='GET', body) {
  const isFile=body instanceof Blob;
  let response;
  try {
    response=await fetch(url,{
      method,
      headers:{'X-Editor':'local','Content-Type':isFile?'application/octet-stream':'application/json'},
      body:isFile?body:JSON.stringify(body)
    });
  } catch {
    throw Error('Нет связи с редактором. Проверьте, что локальный сервер запущен.');
  }
  const data=await response.json();
  if(!response.ok) {
    const error=Error(data.error||'Не удалось выполнить запрос.');
    error.status=response.status;
    throw error;
  }
  return data;
}

export const replan=(url,settings)=>request(url+'/plan','POST',settings);

export async function fileAvailable(url) {
  const response=await fetch(url,{method:'HEAD'}).catch(()=>null);
  if(response?.status===404 || response?.status===410) return false;
  if(!response?.ok) throw Error('Не удалось проверить файл. Проверьте локальный сервер и повторите скачивание.');
  return true;
}

export class Task {
  constructor(onProgress) {
    this.onProgress=onProgress;
    this.cancelled=false;
  }

  async run(options,source) {
    const {url}=await request('/jobs','POST',options);
    this.url=url;
    if(this.cancelled) {
      await this.cancel();
      throw Error('Обработка отменена.');
    }
    let timer, done=false;
    const poll=async()=>{
      try {
        const status=await request(url);
        if(!done && !this.cancelled) this.onProgress(status);
      } catch { /* The upload request owns the final error, if any. */ }
      if(!done && !this.cancelled) timer=setTimeout(poll,220);
    };
    timer=setTimeout(poll,100);
    try {
      return await request(url,'POST',source);
    } finally {
      done=true;
      clearTimeout(timer);
    }
  }

  async cancel() {
    this.cancelled=true;
    if(this.url) await request(this.url,'DELETE');
  }
}

export async function exampleFiles(speech) {
  const title=speech?'Джеймс об учёбе':'Выше облаков';
  const base=speech?'/speech/source.':'/example/source.';
  async function get(ext) {
    const r=await fetch(base+ext);
    if(!r.ok) throw Error('Пример недоступен. Загрузите своё видео.');
    return new File([await r.blob()],title+'.'+ext,{type:ext==='mp4'?'video/mp4':'text/plain'});
  }
  const [file,srt]=await Promise.all([get('mp4'),get('srt')]);
  return {title,file,srt,example:true};
}
