/* Test the offline page, the local editor or the static public site. */
const {chromium}=require('playwright');
const path=require('node:path'),fs=require('node:fs');
const {pathToFileURL}=require('node:url');
const assert=require('node:assert/strict');
const out=process.env.TAKT_SHOTS||'.checks/showcase';
fs.mkdirSync(out,{recursive:true});

async function main(b) {
  const p=await b.newPage({viewport:{width:1440,height:910}});
  const site=process.env.TAKT_SITE ? new URL(process.env.TAKT_SITE).origin : null;
  p.setDefaultTimeout(site?25000:9000);
  const errors=[];
  const server=site || (process.env.TAKT_HTTP==='1'?'http://127.0.0.1:'+(process.env.PORT||8787):null);
  const link=name=>server?server+'/'+name:pathToFileURL(path.resolve(name)).href;
  p.on('pageerror',e=>errors.push(e.message));
  p.on('request',r=>{if(/^https?:/.test(r.url()) && new URL(r.url()).origin!==server) errors.push(r.url())});
  const save=async name=>p.screenshot({path:path.join(out,name+'.png'),fullPage:true});
  p.on('response',r=>{if(r.status()>=400) errors.push(r.status()+' '+r.url())});
  await p.goto(link(site?'':'showcase.html'));
  await p.waitForFunction(()=>document.querySelector('#before').readyState>1);
  if(site) {
    assert.equal(await p.locator('#project').getAttribute('href'),
      'https://github.com/BArL43/takt/archive/refs/heads/main.zip');
    const targets=await p.locator('a').evaluateAll(a=>a.map(x=>x.getAttribute('href')));
    assert(!targets.some(url=>/localhost|127\.0\.0\.1/.test(url)));
    assert.equal(await p.locator('meta[property="og:image"]').getAttribute('content'),
      'https://takt-editor.vercel.app/docs/share.jpg');
  } else {
    assert.equal(await p.locator('#project').innerText(),'Открыть редактор ↗');
  }
  await save('wide');
  await p.click('#watch');
  await p.waitForFunction(()=>document.querySelector('#tour').currentTime>.25);
  const duration=await p.locator('#tour').evaluate(v=>v.duration);
  assert(Math.abs(duration-55.93)<.06);
  for(const at of [7.18,7.49,28.8,48.6,55.8]) {
    await p.locator('#tour').evaluate((v,t)=>v.currentTime=t,at);
    await p.waitForFunction(()=>document.querySelector('#tour').readyState>=2 && !document.querySelector('#tour').seeking);
  }
  await p.keyboard.press('Escape');
  await p.waitForFunction(()=>document.querySelector('#tour').paused && !document.querySelector('#cinema').open);
  await p.click('#sequence');
  for(const id of ['before','after','keep-second']) {
    await p.waitForFunction(name=>{
      const v=document.getElementById(name);
      return !v.paused && v.currentTime>5.9 && !v.hidden;
    },id);
  }
  await p.waitForFunction(()=>document.querySelector('#keep-second').paused);
  assert.match(await p.locator('#sampleMP4').getAttribute('href'),/keep-second.mp4/);
  assert.match(await p.locator('#sampleSRT').getAttribute('href'),/keep-second.srt/);
  if(site) {
    for(const kind of ['SRT','MP4']) {
      const download=p.waitForEvent('download');
      await p.click('#sample'+kind);
      const file=await download;
      const actual=await file.path();
      const expected='real-speech/keep-second.'+kind.toLowerCase();
      assert(fs.readFileSync(actual).equals(fs.readFileSync(expected)),expected);
    }
  }
  await p.locator('[data-clip="after"]').click();
  assert.match(await p.locator('#sampleSRT').getAttribute('href'),/after.srt/);
  for(const [w,size] of [[1024,16],[760,16],[390,16],[320,16],[390,28]]) {
    await p.setViewportSize({width:w,height:830});
    await p.evaluate(n=>document.documentElement.style.fontSize=n+'px',size);
    await save(w+'-'+size);
    const width=await p.evaluate(()=>document.documentElement.scrollWidth);
    if(width>w) console.log('overflow',w,size,await p.evaluate(()=>[...document.querySelectorAll('*')].filter(el=>el.getBoundingClientRect().right>innerWidth+1).map(el=>el.tagName+' '+el.className)));
    assert.equal(width,w);
  }
  await p.goto(link('real-speech/compare.html'));
  const triggers=p.locator('button[data-time]');
  assert.equal(await triggers.count(),6);
  for(let i=0;i<6;i++) {
    await triggers.nth(i).click();
    await p.waitForFunction(n=>{
      const videos=document.querySelectorAll('video');
      return !videos[n%2].paused && videos[(n+1)%2].paused && videos[n%2].currentTime>3.9;
    },i);
  }
  assert.deepEqual(errors,[]);
  console.log('OK · '+(server||'offline')+', video seek, three-way comparison, six jumps and links'+
    (site?', SRT/MP4 downloads':''));
}
(async()=>{
  const b=await chromium.launch({channel:'chrome'});
  try {await main(b)} finally {await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
