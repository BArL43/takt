'use strict';
const players = [...document.querySelectorAll('video')];
for (const p of players) p.onplay = () => {
  if(!p.paused) players.forEach(other => { if(p !== other) other.pause(); });
};
const hint=document.querySelector('article small');
const help=hint.textContent;
document.querySelectorAll('button').forEach((button,i) => {
  button.onclick = () => {
    const p = players[i % 2];
    hint.textContent=help;
    players[1-i%2].pause();
    p.currentTime = Number(button.dataset.time);
    p.play().catch(error=>{
      // Switching sides while a seek is still buffering cancels the old play.
      if(error.name!=='AbortError') hint.textContent='Запустите фрагмент в плеере или скачайте MP4.';
    });
    if (p.getBoundingClientRect().top < 0) p.scrollIntoView({block:'center'});
  };
});
