/* Optional browser acceptance test. Requires an already available Playwright + Chrome. */
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const base = 'http://127.0.0.1:' + (process.env.PORT || 8787);
const work = process.env.TAKT_SHOTS || '.checks/browser';
fs.mkdirSync(work, {recursive:true});

async function run(browser) {
  const p = await browser.newPage({viewport:{width:1366,height:864}, acceptDownloads:true});
  const errors = [], actions = [];
  p.setDefaultTimeout(8000);
  p.on('pageerror', e=>errors.push(e.message));
  p.on('request', r=>{
    const url = new URL(r.url());
    if (url.protocol.startsWith('http') && url.origin !== base) errors.push(r.url());
    if (url.pathname === '/jobs') actions.push(r.postDataJSON().action || 'render');
  });
  const one = id=>p.locator('#'+id);
  const click = id=>one(id).click();
  const wait = id=>one(id).waitFor({state:'visible',timeout:20000});
  const ready = ()=>p.waitForFunction(()=>document.querySelector('#player').readyState>1 &&
    !document.querySelector('#player').seeking && document.querySelector('#busy').hidden);
  const pos = ()=>one('player').evaluate(v=>v.currentTime);
  const seek = async t=>{await one('player').evaluate((v,at)=>v.currentTime=at,t);await ready()};
  const set = async (id,v)=>one(id).evaluate((el,value)=>{
    el.value = value;
    el.dispatchEvent(new Event('input',{bubbles:true}));
    el.dispatchEvent(new Event('change',{bubbles:true}));
  },v);
  const shot = async name=>{
    await p.waitForTimeout(240);
    await p.screenshot({path:path.join(work, name+'.png'),fullPage:true});
  };
  const save = async (id,name)=>{
    const request = p.waitForEvent('download');
    await click(id);
    const file = path.join(work,name);
    await (await request).saveAs(file);
    return fs.readFileSync(file);
  };
  const assemble = async ()=>{
    await click('submit'); await wait('mp4'); await ready();
    assert.equal(await one('preview').textContent(), 'После');
  };
  const example = async id=>{
    await click('examples'); await click(id);
    await p.waitForFunction(n=>document.querySelector('#title').value===n,
      id==='speech'?'Джеймс об учёбе':'Выше облаков');
    await ready();
  };
  const layout = async (w,h)=>{
    await p.setViewportSize({width:w,height:h});
    await p.waitForTimeout(160);
    const check = await p.evaluate(()=>{
      const box = s=>document.querySelector(s).getBoundingClientRect();
      const r = box('#screen');
      const overlap = ['.modes','#framing','#expand'].some(s=>{
        const b=box(s);return r.left < b.right && r.right > b.left && r.top < b.bottom;
      });
      return {width:document.documentElement.scrollWidth, overlap};
    });
    assert(check.width<=w, 'Horizontal overflow at '+w+' px: '+check.width);
    assert(!check.overlap,'Controls overlap at '+w);
  };

  await p.goto(base);
  await one('review').waitFor({timeout:3000});
  await ready();await shot('main');
  assert.deepEqual(actions, ['analyze']);
  assert.match(await one('trimInfo').innerText(),/2 с/);
  await click('mute');
  await seek(2.48); await click('play');
  await p.waitForFunction(()=>document.querySelector('#player').currentTime>4.5, null, {timeout:1500});
  await click('play');
  await click('original'); await seek(2.5); await click('play');
  await p.waitForTimeout(340); await click('play');
  assert((await pos())<4, 'Original must not skip pauses');
  await click('preview');await click('first');
  await click('framing'); await click('fit'); await shot('fit');
  await click('crop'); await set('position',15);
  assert.match(await one('player').evaluate(v=>getComputedStyle(v).objectPosition), /15%/);
  await click('frameDone');await click('reset');await ready();
  await assemble();
  assert.equal(await one('player').evaluate(v=>v.duration),6);
  assert((await save('captions','balloon.srt')).equals(fs.readFileSync('example/ready/result.srt')));
  assert.equal((await save('mp4','balloon.mp4')).subarray(4,8).toString(),'ftyp');
  await seek(4.2); await click('original'); await ready(); assert(Math.abs(await pos()-6.2)<.05);
  await click('preview'); await ready(); assert(Math.abs(await pos()-4.2)<.05);
  await shot('done');
  await example('speech'); await seek(4.52); await shot('speech');
  await click('review');
  const rows = p.locator('#pauseList li');
  assert.equal(await rows.count(),3);
  assert.match(await one('reviewHint').innerText(), /№ 2/);
  await shot('review');
  await p.selectOption('#threshold','-42');
  await p.waitForFunction(()=>document.querySelectorAll('#pauseList li').length===2);
  await p.selectOption('#threshold','-35');
  await p.waitForFunction(()=>document.querySelectorAll('#pauseList li').length===3);
  await set('padding',250);
  await p.waitForFunction(()=>document.querySelector('#paddingOut').textContent.includes('0,25'));
  await set('padding',200);
  await p.waitForFunction(()=>!document.querySelector('#reviewDone').disabled);
  await rows.nth(1).locator('button.listen').click();await p.waitForTimeout(350);
  assert((await pos())>6 && (await pos())<8.6); await one('player').evaluate(v=>v.pause());
  await rows.nth(1).locator('button.decision').click();
  await p.waitForFunction(()=>document.querySelector('#trimInfo').textContent.includes('0,87'));
  await shot('keep');
  await click('reviewDone');
  assert.deepEqual(actions,['analyze','render','analyze'],'Replanning must not decode again');
  await click('submit');await wait('cancel');await click('cancel');await ready();
  assert(await one('mp4').isHidden()); assert(await one('submit').isEnabled());
  await assemble();
  assert.match((await save('captions','kept.srt')).toString(),/00:00:12,453/);
  await click('reset');await ready();await assemble();
  await seek(10.05);await shot('speech-done');
  assert((await save('captions','speech.srt')).equals(fs.readFileSync('real-speech/after.srt')));
  await save('mp4','speech.mp4');
  await click('original');await ready();assert(Math.abs(await pos()-11.183)<.06);

  await one('video').setInputFiles('example/source.mp4');
  await p.waitForFunction(()=>document.querySelector('#title').value===''); await ready();
  await one('srt').setInputFiles({name:'bad.srt',mimeType:'text/plain',buffer:Buffer.from('oops')});
  await p.locator('#message.error').waitFor(); assert(await one('submit').isDisabled());
  await click('clear');await one('title').fill('Утро в горах');
  await p.locator('.styles label').nth(2).click(); await click('trim');
  await p.selectOption('#titleSeconds','3');
  await seek(3.2);assert(await one('headText').isHidden());
  await seek(.2);assert(await one('headText').isVisible());
  await click('editSubs'); await click('addCue');
  await p.locator('#cueList textarea').first().fill('Это первая строка');
  await shot('titles'); await click('cueDone');
  assert.match(await one('subText').innerText(),/первая/);
  await click('framing');await click('fit');await click('frameDone');
  await assemble();
  assert.equal(await one('player').evaluate(v=>v.duration),8);
  assert.match((await save('captions','manual.srt')).toString(),/первая строка/);
  await click('clear'); await assemble();
  assert(await one('captions').isHidden());
  await click('expand'); await p.waitForFunction(()=>!!document.fullscreenElement);
  await p.evaluate(()=>document.exitFullscreen());
  await example('demo');
  await p.emulateMedia({reducedMotion:'reduce'});
  for (const w of [1440,1280,1100,1024,901,900,768,720,640,390,320]) {
    await layout(w, w===1440?900:w===768?680:810);
    if([1440,768,390,320].includes(w))await shot('screen-'+w);
  }
  await layout(390,844); await click('review'); await shot('review-mobile');await click('reviewDone');
  await p.evaluate(()=>document.documentElement.style.fontSize='32px'); await layout(390,844);
  await shot('double');
  assert.deepEqual(errors,[]);
  console.log('OK · редактор, два примера, загрузка, отмена, MP4/SRT, склейки, кадр, субтитры, адаптивность');
}
(async()=>{
  const browser=await chromium.launch({channel:process.env.CHANNEL||'chrome',headless:true});
  try {await run(browser)} finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
