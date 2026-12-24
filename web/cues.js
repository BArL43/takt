// Browser editor uses seconds like HTMLMediaElement. SRT has integer milliseconds.
const pad = num => String(num).padStart(2,'0');

export function fieldTime(t) {
  const ms = Math.round(t*1000);
  return pad(Math.floor(ms/60000))+':'+pad(Math.floor(ms/1000)%60)+','+String(ms%1000).padStart(3,'0');
}

export function parseTime(value) {
  const m=value.trim().match(/^(\d{1,4}):([0-5]\d)(?:[.,](\d{1,3}))?$/);
  if(!m) return null;
  return Number(m[1])*60+Number(m[2])+Number((m[3]||'').padEnd(3,'0'))/1000;
}

function stamp(t) {
  const ms=Math.round(t*1000);
  return pad(Math.floor(ms/3600000))+':'+fieldTime((ms%3600000)/1000);
}

export function serializeCues(items) {
  return items.map(({start,end,text},i)=>[i+1,stamp(start)+' --> '+stamp(end),text.trim(),''].join('\n')).join('\n');
}

export function parseCues(text) {
  if(!text.trim()) throw Error('Файл SRT пуст.');
  const sec=t=>t.split(':').reduce((acc,v)=>acc*60+Number(v.replace(',','.')),0);
  return text.replace(/\r\n?/g,'\n').trim().split(/\n[ \t]*\n+/).map((block,i)=>{
    const lines=block.trim().split('\n');
    if(/^\d+$/.test(lines[0].trim())) lines.shift();
    const parts=lines.shift()?.trim().match(/^(\d\d?:[0-5]\d:[0-5]\d[.,]\d{3})\s*-->\s*(\d\d?:[0-5]\d:[0-5]\d[.,]\d{3})$/);
    const body=lines.map(line=>line.trim()).join('\n').trim();
    if(!parts || !body || body.includes('\0') || sec(parts[1])>=sec(parts[2])) {
      throw Error('Проверьте текст и время в блоке SRT №'+(i+1)+'.');
    }
    if([...body].length>120) throw Error('Разделите блок SRT №'+(i+1)+' на реплики до 120 символов.');
    return {start:sec(parts[1]),end:sec(parts[2]),text:body};
  }).sort((a,b)=>a.start-b.start);
}

// Keep incomplete edits separate from the last valid SRT until Save is pressed.
export class CuePanel {
  constructor({position,seek,update,save}) {
    this.list=document.getElementById('cueList');
    this.error=document.getElementById('cueError');
    this.seek=seek;
    this.update=update;
    this.list.addEventListener('input',()=>this.refresh());
    document.getElementById('addCue').onclick=()=>{
      const start=Math.min(Math.max(0,this.duration-.1),position());
      const current=this.collect(false).find(c=>c.start<=start && start<c.end);
      const at=current && current.end<this.duration ? current.end : start;
      const row=this.row({start:at,end:Math.min(this.duration,at+2),text:''});
      this.list.append(row);
      this.placeholder();
      row.querySelector('textarea').focus();
      row.scrollIntoView({block:'nearest'});
    };
    document.getElementById('cueDone').onclick=()=>{
      try {
        const lines=this.collect(true);
        const data=serializeCues(lines);
        if(new Blob([data]).size>131072) throw Error('Нужен SRT до 128 КиБ.');
        save(data);
      } catch(e) {
        this.error.hidden=false;
        this.error.textContent=e.message;
      }
    };
  }

  open(cues,duration) {
    this.duration=duration;
    this.error.hidden=true;
    this.list.replaceChildren(...cues.map(c=>this.row(c)));
    this.list.scrollTop=0;
    this.placeholder();
  }

  placeholder() {
    this.list.classList.toggle('empty',!this.list.children.length);
  }

  row(cue) {
    const item=document.createElement('li');
    // All markup here is static. User-supplied text is assigned via .value.
    item.innerHTML='<div class="row">'+
      '<button type="button" class="icon listen" aria-label="Перейти к началу реплики"><svg><use href="#i-play"/></svg></button>'+
      '<input type="text" class="start" aria-label="Начало реплики" spellcheck="false">'+
      '<span>–</span><input type="text" class="end" aria-label="Конец реплики" spellcheck="false">'+
      '<button type="button" class="icon removeCue" aria-label="Удалить реплику"><svg><use href="#i-close"/></svg></button>'+
      '</div><textarea rows="2" aria-label="Текст реплики" placeholder="Текст реплики" maxlength="120"></textarea>';
    const start=item.querySelector('.start');
    start.value=fieldTime(cue.start);
    item.querySelector('.end').value=fieldTime(cue.end);
    item.querySelector('textarea').value=cue.text;
    item.querySelector('.removeCue').onclick=()=>{item.remove();this.refresh()};
    item.querySelector('.listen').onclick=()=>{
      const t=parseTime(start.value);
      if(t!==null) this.seek(t);
    };
    return item;
  }

  collect(strict) {
    const cues=[];
    for(const [i,row] of [...this.list.children].entries()) {
      const start=parseTime(row.querySelector('.start').value);
      const end=parseTime(row.querySelector('.end').value);
      const text=row.querySelector('textarea').value.trim().replace(/\n\s*\n/g,'\n');
      if(start===null || end===null || start>=end || !text || text.includes('\0')) {
        if(!strict) continue;
        row.scrollIntoView({block:'nearest'});
        row.querySelector(!text?'textarea':'.start').focus({preventScroll:true});
        throw Error('Реплика №'+(i+1)+'. Заполните текст и время в формате 00:01,500. Конец должен быть позже начала.');
      }
      cues.push({start,end,text});
    }
    return cues.sort((a,b)=>a.start-b.start);
  }

  refresh() {
    this.placeholder();
    this.error.hidden=true;
    this.update(this.collect(false));
  }
}
