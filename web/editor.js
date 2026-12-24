import {format} from './timeline.js';
import {CuePanel, fieldTime, parseCues} from './cues.js';
import {jump, pause, present, rawTime} from './player.js';
import {exampleFiles, fileAvailable, replan, Task, trial} from './services.js';

const $=id=>document.getElementById(id);
const form=$('editor');
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
const singleColumn=matchMedia('(max-width:719px)');
const panes=['main','review','frame','cue'];
let source, plan, output, task, panel='main', layout='crop';
let srt='', cues=[], cueDraft=[], subtitleError='', subVersion=0, reading=false;
let keep=new Set(), planVersion=0, planPending=false, timer;
let entryPoint=null;
let remaining=trial?null:Infinity;
const unsaved=new Set();
function warnBeforeLeaving(event) {
  event.preventDefault();
  event.returnValue=true;
}

function exportState() {
  const final=!$('mp4').hidden;
  $('submit').disabled=!source || !!subtitleError || reading || planPending || !remaining;
  $('submit').hidden=final || !remaining;
  $('locked').hidden=final || !!remaining;
  if(!final && trial) $('format').textContent=remaining===0?
    'Превью доступно без ограничений':remaining===null?'Для экспорта нужен доступ к хранилищу':'MP4 · 720 × 1280 · 9:16';
}

function allowance(left,error) {
  remaining=left;
  $('balance').textContent=error?'Нет доступа':left===2?'2 пробных экспорта':
    left===1?'Ещё 1 экспорт':'Лимит исчерпан';
  $('trialTitle').textContent=left===0?'Оба экспорта использованы':'Пробный доступ';
  $('trialDescription').textContent=error || (left===0?
    'Новые сборки недоступны. Вы можете редактировать видео и смотреть превью.':
    (left===2?'Доступны две сборки.':'Осталась одна сборка.')+
    ' Каждый готовый MP4, в том числе из примера, расходует один экспорт.');
  $('locked').querySelector('span').textContent=error?'Проверить доступ':
    $('downloads').hidden?'Пробный доступ завершён':'Мои ролики';
  exportState();
}

function rememberResult(title,result) {
  unsaved.add(result.video);
  window.addEventListener('beforeunload',warnBeforeLeaving);
  const item=document.createElement('li');
  const label=document.createElement('strong');
  label.textContent=title;
  const duration=document.createElement('small');
  duration.textContent=format(result.after);
  label.append(duration);
  item.append(label);
  const n=$('history').children.length+1;
  for(const [ext,url] of [['mp4',result.video],['srt',result.subtitles]]) {
    if(!url) continue;
    const link=document.createElement('a');
    link.href=url;
    link.download='takt-'+n+'.'+ext;
    link.textContent=ext.toUpperCase()+' ↓';
    link.setAttribute('aria-label','Скачать '+title+' · '+ext.toUpperCase());
    item.append(link);
  }
  $('history').prepend(item);
  $('downloads').hidden=false;
}

function fileLabel(element,file,fallback) {
  element.title=file?file.name:fallback;
  // The visually truncated name uses two spans. Give screen readers one string.
  const input=element.closest('label').control;
  if(file) input.setAttribute('aria-label',(input.id==='srt'?'Субтитры ':'Видео ')+file.name);
  else input.removeAttribute('aria-label');
  const chars=file?Array.from(file.name):[];
  if(chars.length<17) {
    element.textContent=element.title;
    return;
  }
  const head=document.createElement('span'),tail=document.createElement('span');
  head.textContent=chars.slice(0,-11).join('');
  tail.textContent=chars.slice(-11).join('');
  element.replaceChildren(head,tail);
}

function message(text='',error=false) {
  $('message').textContent=text;
  $('message').hidden=!text;
  $('message').classList.toggle('error',error);
}

const settings=()=>({
  minimum_ms:+$('minimum').value,
  padding_ms:+$('padding').value,
  threshold_db:+$('threshold').value,
  keep:[...keep].sort((a,b)=>a-b)
});

function options() {
  return {
    title:$('title').value.trim().replace(/\s+/gu,' '),
    style:form.elements.style.value, title_seconds:+$('titleSeconds').value,
    srt,layout,position:+$('position').value,
    trim:$('trim').checked,pauses:settings()
  };
}

function refresh(reset=false) {
  const config=options();
  const final=output && output.settings===JSON.stringify(config) && panel==='main';
  $('mp4').hidden=!final;
  exportState();
  $('captions').hidden=!final || !output.subtitles;
  $('count').textContent=$('title').value.length+' / 48';
  if(final) $('format').textContent=format(output.before)+' → '+format(output.after)+' · '+
    (output.cuts?'Убрано '+format(output.before-output.after):output.audio?'Без вырезов':'Без звука');
  else if(!trial) $('format').textContent='MP4 · 720 × 1280 · 9:16';
  message(subtitleError,!!subtitleError);
  if(!source) return;
  const cuts=config.trim && panel!=='cue' ? plan.ranges : [];
  const count=cuts.length;
  const noun=count%10===1 && count%100!==11?'склейка':
    [2,3,4].includes(count%10) && ![12,13,14].includes(count%100)?'склейки':'склеек';
  $('trimInfo').textContent=!plan.audio?'Нет звуковой дорожки':
    !config.trim?'Оставить все паузы':count?count+' '+noun+' · −'+format(plan.before-plan.after):
    plan.pauses.length?'Все паузы сохранены':'Длинных пауз нет';
  $('trim').disabled=!plan.audio;
  $('review').disabled=!plan.audio;
  $('framing').disabled=!!task || panel!=='main';
  $('examples').disabled=!!task || panel!=='main';
  $('reviewTotal').textContent=format(plan.before)+' → '+format(config.trim?plan.after:plan.before);
  const check=plan.pauses.findIndex(p=>p.sensitive && !p.kept);
  $('reviewHint').textContent=!config.trim?'Все паузы сохранятся.':
    check>=0?'Проверьте стык № '+(check+1)+'. При −42 дБ границы тишины меняются.':
    count?'Включите фрагмент, чтобы проверить звук на стыке.':'Все слова и паузы останутся на своих местах.';
  present({...config, url:source.url, output:final?output:null,
    peaks:source.peaks, frames:plan.frames, audio:plan.audio, cuts,
    cues:panel==='cue'?cueDraft:cues},reset);
}

function openPanel(next,trigger) {
  if(task || !source || planPending) return;
  pause();
  panel=next;
  for(const name of panes) $(name+'Panel').hidden=name!==panel;
  if(panel==='main') {
    entryPoint?.focus({preventScroll:true});
  } else {
    entryPoint=trigger;
    $(panel+'Title').focus({preventScroll:true});
  }
  refresh();
  if(singleColumn.matches) {
    const target=panel==='main'?form:document.querySelector('.studio');
    target.scrollIntoView({block:'start',behavior:reduced.matches?'instant':'smooth'});
  }
}

$('review').onclick=()=>{
  $('trim').checked=true;
  renderPauses();
  openPanel('review',$('review'));
};
$('reviewDone').onclick=()=>openPanel('main');
$('framing').onclick=()=>openPanel('frame',$('framing'));
$('frameDone').onclick=()=>openPanel('main');
$('editSubs').onclick=()=>{
  cueDraft=cues;
  cuePanel.open(cues,plan.before);
  openPanel('cue',$('editSubs'));
};
$('cancelCues').onclick=()=>openPanel('main');
document.addEventListener('keydown',e=>{
  if(e.key==='Escape' && panel!=='main' && !document.querySelector('dialog[open]')) openPanel('main');
});

function updateSliders() {
  $('minimumOut').textContent=format(+$('minimum').value/1000);
  $('paddingOut').textContent=format(+$('padding').value/1000);
  $('positionOut').textContent=$('position').value+' %';
}

function frame(type) {
  layout=type;
  for(const name of ['fit','crop']) $(name).setAttribute('aria-pressed',String(layout===name));
  $('focusSetting').hidden=layout==='fit';
  updateSliders();
}
for(const name of ['fit','crop']) $(name).onclick=()=>{frame(name);refresh()};
$('position').oninput=()=>{updateSliders();refresh()};
$('resetFrame').onclick=()=>{$('position').value=50;frame('crop');refresh()};

function renderPauses() {
  const list=$('pauseList');
  const scroll=list.scrollTop;
  list.replaceChildren();
  for(const item of plan.pauses) {
    const li=document.createElement('li');
    li.dataset.key=item.id_ms;
    li.className='row'+(item.kept?' kept':item.sensitive?' sensitive':'');
    li.innerHTML='<button type="button" class="icon listen"><svg><use href="#i-play"/></svg></button>'+
      '<span><strong></strong><small></small></span><button type="button" class="decision"></button>';
    const at=fieldTime(Math.round(item.first/30*100)/100).slice(0,-1);
    li.querySelector('strong').textContent=at;
    li.querySelector('small').textContent=item.kept?'Без выреза':'−'+format((item.last-item.first)/30);
    const listen=li.querySelector('.listen');
    listen.setAttribute('aria-label','Прослушать склейку в '+at);
    listen.title=item.sensitive?'Границы тишины зависят от порога. Проверьте звук.':'Прослушать фрагмент';
    listen.onclick=()=>{
      refresh();
      jump(item.first/30-1.1,item.last/30+1.1);
      if(singleColumn.matches) document.querySelector('.studio').scrollIntoView({block:'start'});
    };
    const decision=li.querySelector('.decision');
    decision.textContent=item.kept?'Сократить':'Оставить';
    decision.setAttribute('aria-label',decision.textContent+' паузу в '+at);
    decision.onclick=()=>{
      if(item.kept) keep.delete(item.id_ms); else keep.add(item.id_ms);
      recalculate();
    };
    list.append(li);
  }
  if(!plan.pauses.length) {
    const li=document.createElement('li');
    li.textContent='Подходящих пауз нет. Уменьшите минимальную длину или запас.';
    list.append(li);
  }
  list.scrollTop=scroll;
}

function resetPauses(saved) {
  $('minimum').value=saved?.minimum_ms??800;
  $('padding').value=saved?.padding_ms??200;
  $('threshold').value=saved?.threshold_db??-35;
  keep=new Set(saved?.keep);
  updateSliders();
}

async function measure(job,file) {
  const original=await job.run({action:'analyze'},file);
  if(job.cancelled) throw Error();
  return {original,review:job.url,peaks:original.peaks};
}

async function requestPlan(version,choices) {
  if(source.review) {
    try {return await replan(source.review,choices)}
    catch(e) {
      if(e.status!==410) throw e;
      if(version!==planVersion) return;
      source.review=null;
    }
  }
  // Only re-read the open file on user action. No keep-alive requests.
  const failure=await working(async job=>Object.assign(source,await measure(job,source.file)));
  if(failure) throw failure;
  return replan(source.review,choices);
}

// Late replies must never undo a newer slider position or a manual decision.
function recalculate() {
  clearTimeout(timer);
  const version=++planVersion;
  const list=$('pauseList');
  const focused=list.querySelector('.decision:focus')?.closest('li').dataset.key;
  updateSliders();
  $('reviewDone').disabled=planPending=true;
  list.inert=true;
  timer=setTimeout(async()=>{
    try {
      const choices=settings();
      const revised=await requestPlan(version,choices);
      if(version!==planVersion) return;
      plan={...revised,choices};
      renderPauses();
      refresh();
    } catch(e) {
      if(version!==planVersion) return;
      resetPauses(plan.choices);
      renderPauses();
      refresh();
      $('reviewHint').textContent=e.message;
      if(e.status===410) source.review=null;
    } finally {
      if(version===planVersion) {
        list.inert=false;
        $('reviewDone').disabled=planPending=false;
        exportState();
        // Inert temporarily removes focus. Respect Tab presses during the request.
        if(focused && document.activeElement===document.body) {
          list.querySelector(`li[data-key="${focused}"] .decision`)?.focus({preventScroll:true});
        }
      }
    }
  },65);
}
$('minimum').oninput=$('padding').oninput=recalculate;
$('threshold').onchange=()=>{keep.clear();recalculate()};
$('resetPauses').onclick=()=>{resetPauses();recalculate()};

const cuePanel=new CuePanel({
  position:rawTime,
  seek:t=>{refresh();jump(t)},
  update:items=>{cueDraft=items;refresh()},
  save:text=>{
    setSubtitles(text?new File([text],'Мои субтитры.srt',{type:'text/plain'}):null,false,text);
    openPanel('main');
  }
});

async function setSubtitles(file,reset=false,plainText=null) {
  const version=++subVersion;
  fileLabel($('srtname'),file,'Добавить SRT');
  $('clear').hidden=!file;
  $('editSubs').querySelector('span').textContent=file?'Изменить':'Ввести вручную';
  $('srt').value='';
  srt=subtitleError='';cues=[];
  reading=true;
  $('submit').disabled=true;
  if(file) {
    try {
      if(!file.size || file.size>131072) throw Error('Нужен непустой SRT до 128 КиБ.');
      if(plainText===null) {
        const data=await file.arrayBuffer();
        if(version!==subVersion) return;
        plainText=new TextDecoder('utf-8',{fatal:true}).decode(data);
      }
      srt=plainText;
      cues=parseCues(srt);
    } catch(e) {
      if(version!==subVersion) return;
      subtitleError=e instanceof TypeError?'Сохраните SRT в кодировке UTF-8.':e.message;
    }
  }
  reading=false;
  refresh(reset);
}
$('srt').onchange=e=>{if(e.target.files[0]) setSubtitles(e.target.files[0])};
$('clear').onclick=()=>setSubtitles(null);
$('title').oninput=$('titleSeconds').onchange=$('trim').onchange=()=>refresh();
for(const input of document.querySelectorAll('input[type=radio]')) input.onchange=()=>refresh();

async function restore() {
  if(!source || planPending) return;
  $('title').value=source.title;
  form.elements.style.value='sun';
  $('trim').checked=plan.audio;
  $('position').value=50;$('titleSeconds').value=0;
  resetPauses();frame('crop');
  plan=source.original;
  await setSubtitles(source.srt,true);
}
$('reset').onclick=restore;

function progress({stage,frames,total}) {
  if(task?.cancelled) return;
  if(total) {
    const percent=Math.min(99,Math.floor(frames/total*100));
    $('progress').value=percent;
    $('step').textContent='Собираем ролик · '+percent+' %';
  } else {
    $('progress').removeAttribute('value');
    $('step').textContent=({
      loading:'Загружаем FFmpeg · 32 МБ…',analyzing:'Анализируем видео…',
      preparing:'Готовим монтаж…',checking:'Проверяем MP4…',saving:'Завершаем сборку…'
    })[stage] || 'Читаем файл…';
    $('cancel').disabled=stage==='saving';
  }
}

async function working(operation) {
  if(task) return;
  pause();message();
  task=new Task(progress);
  progress({stage:'upload'});
  $('busy').hidden=false;
  $('fields').disabled=$('examples').disabled=$('framing').disabled=true;
  form.classList.add('busy');
  try {
    await operation(task);
  } catch(e) {
    const error=task.cancelled?Error('Обработка отменена. Настройки сохранены.'):e;
    message(error.message,!task.cancelled);
    return error;
  } finally {
    task=null;
    $('cancel').disabled=false;
    $('busy').hidden=true;
    $('fields').disabled=false;
    $('examples').disabled=panel!=='main';
    $('framing').disabled=!source || panel!=='main';
    if(!source) {
      $('review').disabled=$('editSubs').disabled=true;
      $('trim').disabled=$('srt').disabled=$('clear').disabled=true;
      $('unsupported').hidden=false;
      $('unsupported').textContent='Выберите видео или откройте пример.';
    }
    form.classList.remove('busy');
  }
}
$('cancel').onclick=async()=>{
  if(!task) return;
  $('cancel').disabled=true;
  $('step').textContent='Останавливаем…';
  try {await task.cancel()} catch(e) {message(e.message,true)}
};

function load(input) {
  return working(async job=>{
    const media=await input;
    if(job.cancelled) throw Error();
    const measured=await measure(job,media.file);
    if(source) URL.revokeObjectURL(source.url);
    source={...media,...measured,url:URL.createObjectURL(media.file)};
    plan=source.original;output=null;
    $('editSubs').disabled=$('srt').disabled=$('clear').disabled=false;
    fileLabel($('filename'),media.example?null:media.file,'Загрузить видео');
    const size=(media.file.size/1048576).toLocaleString('ru',{maximumFractionDigits:2})+' МиБ';
    $('spec').textContent=media.example?(trial?'До 150 МиБ и 2 минут':'или перетащить файл сюда'):size+' · Заменить видео';
    $('drop').title=media.example?'MP4, MOV, WebM, MKV · до 150 МиБ и 2 минут':media.file.name;
    await restore();
  });
}

function chooseVideo(file,captions=null) {
  if(!file || task) return;
  if(!/\.(mp4|mov|webm|mkv|m4v)$/i.test(file.name) || !file.size || file.size>150*1048576) {
    return message('Выберите MP4, MOV, WebM или MKV до 150 МиБ. Выбор не изменился.',true);
  }
  load({file,title:'',srt:captions,example:false}).then(()=>{
    if(source?.file===file) $('title').focus({preventScroll:true});
  });
}
$('video').onchange=e=>{chooseVideo(e.target.files[0]);e.target.value=''};
for(const event of ['dragover','dragleave','drop']) {
  document.addEventListener(event,e=>{
    e.preventDefault();
    if(task || panel!=='main' || document.querySelector('dialog[open]')) return;
    $('drop').classList.toggle('over',event==='dragover');
    if(event==='drop') {
      const files=[...e.dataTransfer.files];
      const video=files.find(f=>!f.name.toLowerCase().endsWith('.srt'));
      const captions=files.find(f=>f.name.toLowerCase().endsWith('.srt'));
      if(video) chooseVideo(video,captions);
      else if(captions && source) setSubtitles(captions);
    }
  });
}

function openDialog(dialog) {
  pause();dialog.showModal();
  if(!reduced.matches) dialog.animate(
    [{transform:'scale(.96)',opacity:0},{transform:'scale(1)',opacity:1}],
    {duration:180,easing:'ease-out'});
}
$('examples').onclick=()=>{
  for(const video of $('library').querySelectorAll('video')) video.preload='auto';
  openDialog($('library'));
};
$('help').onclick=()=>openDialog($('guide'));
for(const dialog of document.querySelectorAll('dialog')) {
  dialog.querySelector('.dismiss').onclick=()=>dialog.close();
  dialog.onclick=e=>{
    const r=dialog.getBoundingClientRect();
    if(e.target===dialog && (e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)) dialog.close();
  };
}
for(const name of ['demo','speech']) $(name).onclick=()=>{
  $('library').close();
  if(panel!=='main') openPanel('main');
  load(exampleFiles(name==='speech'));
};

form.noValidate=true;
form.onsubmit=async e=>{
  e.preventDefault();
  if(panel!=='main' || task || $('submit').hidden || $('submit').disabled) return;
  if(!source) return message('Выберите видео.',true);
  const config=options();
  if(!config.title) {
    $('title').focus();
    return message('Введите заголовок.',true);
  }
  await working(async job=>{
    let result;
    try {
      const ref=source.review?{analysis:source.review}:{};
      result=await job.run({...config,...ref},source.file);
    } catch(e) {
      // A browser tab may outlive the cached analysis. Re-measure on demand.
      if(e.status!==410 || job.cancelled) throw e;
      source.review=null;
      result=await job.run(config,source.file);
    }
    if(job.cancelled) throw Error();
    output={...result,settings:JSON.stringify(config)};
    if(trial) rememberResult(config.title,result);
    const href=url=>url.startsWith('blob:')?url:url+'?download';
    $('mp4').href=href(result.video);
    if(result.subtitles) $('captions').href=href(result.subtitles);
    else $('captions').removeAttribute('href');
    refresh(true);
    if(cues.length>result.cues) message('Реплик в ролике — '+result.cues+' из '+cues.length+
      '. Остальные попали в вырезы или за границы видео.');
  });
  if(!$('mp4').hidden) {
    $('mp4').focus({preventScroll:true});
    $('stage').scrollIntoView({block:'nearest',behavior:reduced.matches?'instant':'smooth'});
  }
};
document.addEventListener('resultlost',()=>{
  output=null;refresh();
  message('Срок хранения результата истёк. Соберите ролик ещё раз.',true);
});
// Check the actual file even when a buffered video still plays after expiry.
for(const link of [$('mp4'),$('captions')]) link.onclick=async event=>{
  if(link.protocol==='blob:') return;
  event.preventDefault();
  const selected=output;
  try {
    const available=await fileAvailable(link.href);
    if(output!==selected || link.hidden || task) return;
    if(!available) document.dispatchEvent(new Event('resultlost'));
    // A detached copy retains the filename and download attribute, without this handler.
    else link.cloneNode(false).click();
  } catch(e) {
    if(output===selected) message(e.message,true);
  }
};
document.addEventListener('nofullscreen',()=>message('Полноэкранный режим недоступен.',true));
$('framing').disabled=$('submit').disabled=true;
if(trial) {
  $('storageInfo').textContent='FFmpeg загружается при первой обработке (32 МБ). Видео обрабатывается в браузере. Доступны два пробных экспорта. Скачайте результат до закрытия или обновления вкладки.';
  document.addEventListener('click',event=>{
    const link=event.target.closest('a[download]');
    if(link && unsaved.delete(link.href) && !unsaved.size) {
      window.removeEventListener('beforeunload',warnBeforeLeaving);
    }
  });
  $('allowance').hidden=false;
  $('allowance').onclick=$('locked').onclick=()=>openDialog($('trialDialog'));
  trial.watch(allowance);
} else {
  document.querySelector('.brand').href='/showcase.html';
  document.querySelector('#guide a').href='/showcase.html#sound';
}
load(exampleFiles(false));
