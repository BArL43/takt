'use strict';
const players = [...document.querySelectorAll('video')];
for (const p of players) p.onplay = () => players.forEach(other => { if(p !== other) other.pause(); });
document.querySelectorAll('button').forEach((button,i) => {
  button.onclick = () => {
    const p = players[i % 2];
    p.currentTime = Number(button.dataset.time);
    p.play();
    if (p.getBoundingClientRect().top < 0) p.scrollIntoView({block:'center'});
  };
});
