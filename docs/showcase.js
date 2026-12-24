'use strict';
const byId=id=>document.getElementById(id);
const versions=[
  {id:'before',label:'Исходник · 14,90 с',length:'1,10 с',start:6.60,end:9.42,
   note:'Длина паузы после English в оригинале.'},
  {id:'after',label:'Авто · 13,37 с',length:'0,44 с',start:6.60-14/30,end:9.42-34/30,
   note:'Из этой паузы убраны 20 кадров. Тихий конец слова стал короче.'},
  {id:'keep-second',label:'С правкой · 14,03 с',length:'1,10 с',start:6.60-14/30,end:9.42-14/30,
   note:'Вторая пауза сохранена целиком. Две другие стали короче.'}
];
const buttons=[...document.querySelectorAll('[data-clip]')];
const cinema=byId('cinema'),tour=byId('tour');
let playingSeries=false, tick=0, change=0;
const idle='Воспроизведутся короткие отрывки одной фразы.';

function stopSeries(text=idle) {
  ++change;
  playingSeries=false;
  cancelAnimationFrame(tick);
  for(const {id} of versions) byId(id).pause();
  byId('sequenceLabel').textContent='Слушать три версии';
  byId('status').textContent=text;
}

function choose(index) {
  const chosen=versions[index];
  for(const [i,v] of versions.entries()) {
    const movie=byId(v.id);
    movie.pause();
    movie.hidden=i!==index;
    buttons[i].setAttribute('aria-pressed',String(i===index));
  }
  byId('sampleLabel').textContent=chosen.label;
  byId('sampleMP4').href='real-speech/'+chosen.id+'.mp4';
  byId('sampleSRT').href='real-speech/'+chosen.id+'.srt';
  byId('pauseLength').textContent=chosen.length;
  byId('explain').textContent=chosen.note;
  const selected=byId(chosen.id);
  selected.currentTime=chosen.start;
  return selected;
}

async function playSeries(index,token) {
  const video=choose(index);
  byId('status').textContent=(index+1)+' из 3 · '+versions[index].label;
  try {await video.play()} catch {
    if(token===change) stopSeries('Запустите фрагмент в плеере.');
    return;
  }
  const monitor=()=>{
    if(!playingSeries || token!==change) return;
    if(video.currentTime>=versions[index].end || video.ended) {
      video.pause();
      if(index<2) {
        setTimeout(()=>{if(token===change) playSeries(index+1,token)},360);
      } else stopSeries('Сравнение завершено. Выберите версию, чтобы послушать её целиком.');
    } else if(video.paused) stopSeries();
    else tick=requestAnimationFrame(monitor);
  };
  monitor();
}

for(const [index,button] of buttons.entries()) button.onclick=()=>{
  stopSeries('Запустите видео в плеере или скачайте выбранную версию.');
  const movie=choose(index);
  movie.currentTime=0;
};
byId('sequence').onclick=()=>{
  if(playingSeries) return stopSeries();
  stopSeries();
  playingSeries=true;
  byId('sequenceLabel').textContent='Остановить';
  if(matchMedia('(max-width:840px)').matches) document.querySelector('.viewer').scrollIntoView({block:'center'});
  playSeries(0,change);
};
function watch() {
  stopSeries();
  cinema.showModal();
  tour.currentTime=0;
  tour.play().catch(()=>{});
}
byId('watch').onclick=document.querySelector('.screenshot').onclick=watch;
byId('close').onclick=()=>cinema.close();
cinema.oncancel=cinema.onclose=()=>tour.pause();
cinema.onclick=e=>{if(e.target===cinema) cinema.close()};
byId('copy').onclick=async()=>{
  const block=document.querySelector('code');
  try {
    await navigator.clipboard.writeText(block.textContent);
    byId('copied').textContent='Команды скопированы. Вставьте их в терминал.';
  } catch {
    const range=document.createRange();
    range.selectNodeContents(block);
    const selection=getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    byId('copied').textContent='Команды выделены. Скопируйте их и вставьте в терминал.';
  }
};

// The downloadable showcase can also be opened offline or by the local editor.
if(location.protocol==='file:' || ['127.0.0.1','localhost'].includes(location.hostname) && location.pathname==='/showcase.html') {
  byId('guide').href='README.md';
  byId('measurements').href='real-speech/README.md';
  byId('project').href=location.protocol==='file:'?'http://127.0.0.1:8787/':'/';
  byId('project').textContent='Открыть редактор ↗';
  byId('copied').textContent='После запуска сервера откройте локальный адрес.';
  byId('openEditor').href=byId('project').href;
  document.querySelector('.offer').textContent='Для монтажа запустите локальный редактор на Python.';
} else {
  byId('openEditor').href='/editor/';
}
