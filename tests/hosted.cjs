/* Exercise a real static build and real FFmpeg in a fresh, isolated Chrome
 * profile. Uses existing Playwright + Chrome and the editor's pinned CDN files. */
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const site=new URL(process.env.TAKT_SITE||'http://127.0.0.1:8793').origin;
const out=process.env.TAKT_SHOTS||'.checks/hosted';
fs.mkdirSync(out,{recursive:true});
const errors=[], network=[];
const open=async(context,home=false)=>{
  const page=await context.newPage();
  page.setDefaultTimeout(30000);
  page.on('pageerror',e=>errors.push(e.message));
  if(home) {
    await page.goto(site);
    await page.click('#openEditor');
  } else await page.goto(site+'/editor/');
  await ready(page);
  assert.match(page.url(),/\/editor\/?$/);
  return page;
};
const ready=p=>p.waitForFunction(()=>document.querySelector('#busy')?.hidden &&
    document.querySelector('#player').readyState>=2 && !document.querySelector('#player').seeking);
const idle=p=>p.waitForSelector('#busy',{state:'hidden',timeout:220000});
const remaining=(p,n)=>p.waitForFunction(label=>document.querySelector('#balance').textContent===label,
  ['Лимит исчерпан','Ещё 1 экспорт','2 пробных экспорта'][n],{timeout:7000});
const shot=async(p,name)=>{
  await p.waitForTimeout(270);
  await p.screenshot({path:path.join(out,name+'.png'),fullPage:true});
};
const save=async(p,selector,name)=>{
  const pending=p.waitForEvent('download');
  await p.click(selector);
  const result=await pending;
  const file=path.join(out,name);
  await result.saveAs(file);
  assert(result.suggestedFilename().endsWith(path.extname(name)));
  return fs.readFileSync(file);
};
const render=async(p,n)=>{
  await p.click('#submit'); await idle(p);
  assert(await p.isVisible('#mp4'),await p.textContent('#message'));
  await remaining(p,n); await ready(p);
  assert.equal(await p.innerText('#preview'),'После');
  await p.click('#play');
  await p.waitForFunction(()=>document.querySelector('#player').currentTime>.14);
  await p.click('#play');
};
function audit(request) {
  const url=new URL(request.url());
  if(!url.protocol.startsWith('http')) return;
  network.push(url.href);
  if(!['GET','HEAD'].includes(request.method()) || request.postDataBuffer()!==null ||
    (url.origin!==site && !/^https:\/\/(cdn\.jsdelivr\.net\/npm|unpkg\.com)\/@ffmpeg\/core@0\.12\.10\/dist\/esm\/ffmpeg-core\.(js|wasm)$/.test(url.href)) ||
    /private-takt|personal-title|\/jobs/.test(decodeURIComponent(url.href))) errors.push(request.method()+' '+url);
}
async function main(browser) {
  const context=await browser.newContext({viewport:{width:1366,height:864}});
  context.on('request',audit);
  const p=await open(context,true);
  await remaining(p,2);
  assert(!network.some(u=>u.includes('ffmpeg-core')));
  await shot(p,'entry');
  await p.setInputFiles('#video',{name:'broken.mp4',mimeType:'video/mp4',buffer:Buffer.from('no media')});
  await idle(p);
  assert.match(await p.textContent('#message'),/прочитать видео/);
  assert.equal(await p.inputValue('#title'),'Выше облаков');
  await remaining(p,2);
  const upload=(ext,type)=>p.setInputFiles(ext==='srt'?'#srt':'#video',
    {name:'private-takt.'+ext,mimeType:type,buffer:fs.readFileSync('real-speech/before.'+ext)});
  await upload('mp4','video/mp4'); await idle(p); await ready(p);
  assert.equal(await p.inputValue('#title'),'');
  assert.match(await p.innerText('#trimInfo'),/3 склейки/);
  await p.fill('#title','personal-title · Тест');
  await p.setInputFiles('#srt',{name:'bad.srt',mimeType:'text/plain',buffer:Buffer.from('00x')});
  await p.waitForSelector('#message.error');
  assert(await p.isDisabled('#submit'));
  await upload('srt','text/plain');
  await p.click('#submit');
  await p.waitForFunction(()=>document.querySelector('#progress').value>0);
  await shot(p,'in-progress');
  await p.click('#cancel'); await idle(p);
  assert.match(await p.innerText('#message'),/отменена/);
  await remaining(p,2);
  console.log('PASS · file errors and cancellation leave two exports');
  const second=await open(context);
  await remaining(second,2);
  await p.click('#submit');
  await p.waitForFunction(()=>document.querySelector('#progress').value>0);
  if(await p.evaluate(()=>!!navigator.locks)) {
    await second.click('#submit'); await idle(second);
    assert.match(await second.textContent('#message'),/другой вкладке/);
  }
  await idle(p);
  assert(await p.isVisible('#mp4'),await p.textContent('#message'));
  await remaining(p,1); await remaining(second,1); await ready(p);
  assert.equal(await p.innerText('#preview'),'После');
  const meta=await p.locator('#player').evaluate(v=>[v.videoWidth,v.videoHeight,v.duration]);
  assert.deepEqual(meta.slice(0,2),[720,1280]);
  assert(Math.abs(meta[2]-401/30)<.05);
  await p.click('#play');
  await p.waitForFunction(()=>document.querySelector('#player').currentTime>.3);
  await p.click('#play');
  const first=await save(p,'#mp4','speech.mp4');
  assert(first.length>100000 && first.subarray(4,8).toString()==='ftyp');
  assert((await save(p,'#captions','speech.srt')).equals(fs.readFileSync('real-speech/after.srt')));
  assert(first.equals(await save(p,'#mp4','repeat.mp4')));
  await remaining(p,1); await shot(p,'first');
  await second.reload(); await ready(second); await remaining(second,1);
  console.log('PASS · first export, MP4 playback, SRT, repeat download, tab lock and reload');
  await p.click('#review');
  assert.equal(await p.locator('#pauseList li.sensitive').count(),1);
  await p.locator('#pauseList li .decision').nth(1).click();
  await p.waitForSelector('#pauseList li.kept');
  await p.click('#reviewDone');
  await p.fill('#title','Джеймс об учёбе');
  await p.selectOption('#titleSeconds','3');
  await p.click('label:has(input[value="paper"])');
  await render(p,0); await remaining(second,0);
  const last=await save(p,'#mp4','keep.mp4');
  assert(last.length>100000 && !first.equals(last));
  assert((await save(p,'#captions','keep.srt')).equals(fs.readFileSync('real-speech/keep-second.srt')));
  await shot(p,'second');
  await p.fill('#title','Третья попытка');
  assert(!await p.isVisible('#submit') && await p.isDisabled('#submit'));
  assert(await p.isVisible('#locked'));
  await p.locator('#editor').evaluate(form=>form.requestSubmit());
  assert(!await p.isVisible('#busy'));
  await p.click('#locked');
  assert.equal(await p.locator('#history li').count(),2);
  assert(first.equals(await save(p,'#history li:last-child a[download$=".mp4"]','first-again.mp4')));
  assert(last.equals(await save(p,'#history li:first-child a[download$=".mp4"]','second-again.mp4')));
  await shot(p,'history');
  await p.keyboard.press('Escape');
  await second.reload(); await ready(second); await remaining(second,0);
  assert(await second.isVisible('#locked') && await second.isDisabled('#submit'));
  assert.equal(await second.locator('#history li').count(),0);
  for(const [w,h] of [[768,930],[390,844],[320,690]]) {
    await second.setViewportSize({width:w,height:h});
    await shot(second,'locked-'+w);
    assert.equal(await second.evaluate(()=>document.documentElement.scrollWidth),w);
  }
  console.log('PASS · second edit, third blocked across tabs + reload, both previous downloads match');
  assert(network.some(s=>s.endsWith('ffmpeg-core.wasm')));
  // Check the adapter too, including a submit that bypasses the form controls.
  const refused=await second.evaluate(async()=>{
    const {trial}=await import('/services.js');
    try { await trial.render(()=>true); return false; }
    catch(e) { return e.message.includes('использованы'); }
  });
  assert(refused);
  await context.close();
  const isolated=await browser.newContext();
  const a=await open(isolated), b=await open(isolated);
  const debit=page=>page.evaluate(async()=>{
    const {trial}=await import('/services.js');
    const result=await Promise.allSettled([trial.commit(),trial.commit()]);
    return result.filter(r=>r.status==='fulfilled').length;
  });
  const totals=await Promise.all([debit(a),debit(b)]);
  assert.equal(totals[0]+totals[1],2);
  await isolated.close();
  const blocked=await browser.newContext();
  await blocked.addInitScript(()=>Object.defineProperty(window,'indexedDB',{get(){throw Error('blocked')}}));
  const noStorage=await open(blocked);
  assert(await noStorage.isDisabled('#submit') && await noStorage.isVisible('#locked'));
  await noStorage.click('#locked');
  assert.match(await noStorage.innerText('#trialDescription'),/хранение данных/);
  await blocked.close();
  assert.deepEqual(errors,[]);
  console.log('PASS · adapter lock, transactional limit and blocked browser storage');
  console.log('PASS · '+network.length+' read-only HTTP requests, no media upload · '+site);
}
(async()=>{
  const b=await chromium.launch({channel:'chrome'});
  try {await main(b)} finally {await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
