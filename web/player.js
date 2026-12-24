import {clock, editPeaks, format, nextPosition, project, unproject} from './timeline.js';
import {fieldTime} from './cues.js';

const $=id=>document.getElementById(id);
const player=$('player'), screen=$('screen'), stage=$('stage');
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
let edit, mode='preview', final=false, peaks=[], speed=1;
let dragging=false, resume=false, drawing, stopAt=null;
const activeCuts=()=>edit && mode==='preview' && !final ? edit.cuts : [];
export const rawTime=()=>final ? unproject(player.currentTime,edit.cuts) : player.currentTime;
export const pause=()=>{ player.pause(); stopAt=null; };
export function jump(seconds, until=null) {
  pause();
  if(!Number.isFinite(player.duration)) return;
  player.currentTime=Math.min(player.duration,Math.max(0,seconds));
  if(until!==null) {
    stopAt=until;
    player.play().catch(()=>{stopAt=null});
  }
}

function icon(id,name,label) {
  $(id).querySelector('use').setAttribute('href','#i-'+name);
  $(id).setAttribute('aria-label',label);
  $(id).title=label;
}

function alignTab(immediate=false) {
  const item=$(mode), pill=$('pill');
  const effect=reduced.matches || immediate ? 'none' :
    'transform 260ms cubic-bezier(.18,.86,.28,1), width 260ms cubic-bezier(.18,.86,.28,1)';
  pill.style.transition=effect;
  pill.style.transform='translateX('+item.offsetLeft+'px)';
  pill.style.width=item.offsetWidth+'px';
}

function fitScreen() {
  const h=stage.clientHeight, w=stage.clientWidth;
  const toolbar=Math.max($('original').parentNode.offsetWidth, $('framing').offsetWidth+48);
  stage.classList.toggle('stacked', (w-(h-56)*9/16)/2<toolbar+34 && w>0);
  const ratio=player.videoWidth/player.videoHeight || 4/3;
  screen.style.setProperty('--screen-width',Math.max(0,h-86)*9/16+'px');
  screen.style.setProperty('--source-width',Math.max(0,h-134)*ratio+'px');
  screen.style.setProperty('--ratio',String(ratio));
}

new ResizeObserver(()=>{ fitScreen();alignTab(true);paintWave(); }).observe(stage);
new ResizeObserver(()=>paintWave()).observe($('wave'));

// Both background and framing diagram are drawn from the current decoded frame.
// No extra decoder or network requests are needed for the second view.
function drawFrame() {
  if(!edit || player.readyState<2 || player.error) return;
  const w=player.videoWidth,h=player.videoHeight,ratio=w/h;
  if(!$('matte').hidden) {
    const canvas=$('matte');
    const sx=Math.min(w,h*9/16),sy=Math.min(h,w*16/9);
    canvas.getContext('2d').drawImage(player,(w-sx)/2,(h-sy)/2,sx,sy,0,0,90,160);
  }
  if(!$('framePanel').hidden && !final) {
    const canvas=$('wide');
    if(canvas.width!==Math.round(256*ratio) || canvas.height!==256) {
      canvas.width=Math.max(1,Math.round(256*ratio));canvas.height=256;
    }
    canvas.getContext('2d').drawImage(player,0,0,canvas.width,canvas.height);
    const fit=edit.layout==='fit', wide=ratio>9/16;
    const fraction=fit ? 1 : wide ? (9/16)/ratio : (16/9)*ratio;
    const viewport=$('viewport').style;
    viewport.width=(wide ? fraction*100 : 100)+'%';
    viewport.height=(wide ? 100 : fraction*100)+'%';
    viewport.left=(wide ? edit.position*(1-fraction) : 0)+'%';
    viewport.top=(wide ? 0 : edit.position*(1-fraction))+'%';
    $('edges').firstElementChild.textContent=wide?'Слева':'Сверху';
    $('edges').lastElementChild.textContent=wide?'Справа':'Снизу';
    const exact=Math.abs(1-(16/9)*ratio)<.002;
    $('focusSetting').hidden=fit || exact;
    $('frameHint').textContent=exact?'Исходник уже совпадает с форматом 9:16.':
      fit?'В кадре останется весь исходник. Свободное место займёт размытая копия видео.':
      'Сдвиньте рамку, чтобы оставить главное в кадре. Затемнённые края останутся за его пределами.';
  }
}

export function present(data,reset=false) {
  const t=reset ? 0 : rawTime();
  edit=data;
  const head=$('headText');
  head.firstChild.textContent=edit.title;
  head.className=edit.style+(edit.title.length>25?' long':'');
  $('preview').textContent=edit.output?'После':'Превью';
  $('mute').disabled=!edit.audio;
  $('mute').title=edit.audio?'Звук':'Без звуковой дорожки';
  showMode('preview',t,reset);
}

function showMode(next,sourceTime=rawTime(),reset=false) {
  if(!edit) return;
  mode=next;
  final=mode==='preview' && !!edit.output;
  const url=final?edit.output.video:edit.url;
  const fit=mode==='preview' && !final && edit.layout==='fit';
  const offset=mode==='preview' && !final ? edit.position+'%' : '50%';
  player.style.objectPosition=offset+' '+offset;
  $('matte').hidden=!fit;
  screen.classList.toggle('fit',fit);
  screen.classList.toggle('raw',mode==='original');
  $('overlay').hidden=mode==='original'||final;
  $('original').setAttribute('aria-pressed',String(mode==='original'));
  $('preview').setAttribute('aria-pressed',String(mode==='preview'));
  peaks=final ? editPeaks(edit.peaks,edit.cuts) : edit.peaks;
  const pos=final?project(sourceTime,edit.cuts):nextPosition(sourceTime,activeCuts());
  const wasPlaying=!player.paused && !reset;
  if(player.getAttribute('src')!==url) {
    pause();
    $('unsupported').hidden=true;
    $('play').disabled=$('scrub').disabled=true;
    player.onloadedmetadata=()=>{
      player.playbackRate=speed;
      player.currentTime=Math.min(pos,player.duration || 0);
      $('scrub').max=player.duration||1;
      $('play').disabled=$('scrub').disabled=false;
      fitScreen();updateTime();
      if(wasPlaying) player.play().catch(()=>{});
    };
    player.src=url;
  } else {
    if(reset) pause();
    if(Math.abs(pos-player.currentTime)>.001) player.currentTime=pos;
  }
  fitScreen();alignTab(reset);updateTime();
}
$('original').onclick=()=>showMode('original');
$('preview').onclick=()=>showMode('preview');

function updateTime() {
  if(!edit) return;
  const t=player.currentTime, visible=project(t,activeCuts());
  const end=mode==='original' ? edit.frames/30 : project(edit.frames/30,edit.cuts);
  $('duration').textContent=clock(Math.round(end));
  $('now').textContent=clock(player.ended?Math.round(end):visible);
  if(!dragging) $('scrub').value=t;
  $('scrub').setAttribute('aria-valuetext',format(visible));
  if(!$('cuePanel').hidden) $('cueTime').textContent=fieldTime(rawTime());
  if(!$('overlay').hidden) {
    $('headText').hidden=!edit.title || (edit.title_seconds>0 && visible>=edit.title_seconds);
    const caption=edit.cues.filter(c=>c.start<=t && t<c.end).map(c=>c.text).join('\n');
    if($('subText').firstChild.textContent!==caption) $('subText').firstChild.textContent=caption;
    $('subText').hidden=!caption;
  }
  drawFrame(); paintWave();
}

function paintWave() {
  if(!edit) return;
  const canvas=$('wave'), width=canvas.clientWidth, height=canvas.clientHeight;
  if(!width||!height) return;
  const ratio=devicePixelRatio||1;
  if(canvas.width!==Math.round(width*ratio)||canvas.height!==Math.round(height*ratio)) {
    canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);
  }
  const ctx=canvas.getContext('2d');
  ctx.setTransform(ratio,0,0,ratio,0,0);
  ctx.clearRect(0,0,width,height);
  const portion=Math.min(1,player.currentTime/player.duration||0);
  $('cursor').style.transform='translateX('+portion*(width-2)+'px)';
  const count=Math.max(1,Math.floor((width-14)/4));
  const projectX=frame=>7+(width-14)*frame/edit.frames;
  for(const [first,last] of edit.cuts) {
    if(final) {
      const seam=project(first/30,edit.cuts)/edit.output.after;
      ctx.fillStyle='#ff813f';
      ctx.fillRect(6+seam*(width-14),2,2,height-4);
    } else {
      const left=projectX(first),w=Math.max(2,projectX(last)-left);
      ctx.fillStyle='#ffdbc6';
      ctx.beginPath();ctx.roundRect(left,4,w,height-8,Math.min(w/2,6));ctx.fill();
      ctx.fillStyle='#ff7938';ctx.fillRect(left,8,1.5,height-16);
      ctx.fillRect(left+w-1.5,8,1.5,height-16);
    }
  }
  ctx.lineCap='round';
  for(let i=0;i<count;i++) {
    const u=i/count,x=7+u*(width-12);
    let a=0;
    for(let j=Math.floor(u*peaks.length);j<(i+1)*peaks.length/count;j++) a=Math.max(a,peaks[j]);
    const h=peaks.length?Math.max(1,a*(height-13)/100):(i%10===0?20:7);
    ctx.strokeStyle=u<portion?'#ed5d23':'#9395a0';
    ctx.lineWidth=peaks.length?2.25:1.4;
    ctx.beginPath();ctx.moveTo(x,(height-h)/2);ctx.lineTo(x,(height+h)/2);ctx.stroke();
  }
}

function playing() {
  if(!player.seeking && !dragging) {
    const t=player.currentTime, next=nextPosition(t,activeCuts());
    if(stopAt!==null && t>=stopAt) pause();
    else if(next>t && t<player.duration) player.currentTime=Math.min(next,player.duration);
  }
  updateTime();
  if(!player.paused) drawing=requestAnimationFrame(playing);
}
player.onplay=()=>{icon('play','pause','Пауза');cancelAnimationFrame(drawing);playing()};
player.onpause=()=>{
  icon('play','play','Воспроизвести');stopAt=null;
  cancelAnimationFrame(drawing);updateTime();
};
player.ontimeupdate=player.onseeked=player.onloadeddata=updateTime;
player.onerror=()=>{
  $('unsupported').hidden=false;
  $('play').disabled=$('scrub').disabled=true;
  $('duration').textContent='–:––';
  $('unsupported').textContent=final?'Результат недоступен. Соберите ролик ещё раз.':
    'Браузер не может показать исходник. Соберите ролик для просмотра в MP4.';
  if(final) document.dispatchEvent(new Event('resultlost'));
};
function togglePlay() {
  if(player.paused) player.play().catch(()=>{});
  else pause();
}
$('play').onclick=togglePlay;
screen.onclick=()=>{if(!player.controls) togglePlay()};
$('first').onclick=()=>{player.currentTime=nextPosition(0,activeCuts())};
$('last').onclick=()=>{if(player.duration) player.currentTime=player.duration};
$('speed').onclick=()=>{
  const speeds=[1,1.25,1.5,2,.5,.75];
  speed=speeds[(speeds.indexOf(speed)+1)%speeds.length];
  player.playbackRate=speed;
  $('speed').textContent=speed.toLocaleString('ru')+'×';
};
$('mute').onclick=()=>{player.muted=!player.muted};
player.onvolumechange=()=>icon('mute',player.muted?'muted':'volume',player.muted?'Включить звук':'Выключить звук');
$('expand').onclick=async()=>{
  try {
    if(document.fullscreenElement) await document.exitFullscreen();
    else if(stage.requestFullscreen) await stage.requestFullscreen();
    else if(player.webkitEnterFullscreen) player.webkitEnterFullscreen();
    else throw Error();
  } catch {document.dispatchEvent(new Event('nofullscreen'))}
};
document.onfullscreenchange=()=>{player.controls=!!document.fullscreenElement;fitScreen()};
$('scrub').onpointerdown=()=>{resume=!player.paused;dragging=true;pause()};
$('scrub').oninput=e=>{
  if(player.duration) player.currentTime=nextPosition(+e.target.value,activeCuts());
  updateTime();
};
function finishScrub() {
  if(!dragging) return;
  dragging=false;
  if(resume) player.play().catch(()=>{});
}
window.addEventListener('pointerup',finishScrub);
window.addEventListener('pointercancel',finishScrub);
document.addEventListener('keydown',e=>{
  if(!edit || document.querySelector('dialog[open]') || e.target.closest('input,textarea,button,a,video,select') ||
     e.ctrlKey || e.altKey || e.metaKey) return;
  if(e.code==='Space'){e.preventDefault();togglePlay()}
  if(e.code==='ArrowRight'||e.code==='ArrowLeft') {
    e.preventDefault();
    const cuts=activeCuts(), t=project(player.currentTime,cuts);
    player.currentTime=unproject(Math.max(0,t+(e.code==='ArrowRight'?1:-1)),cuts);
  }
});
