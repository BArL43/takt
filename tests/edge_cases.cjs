/* Interactive development fixtures. Run with --show for the dev-only switch. */
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const base='http://127.0.0.1:'+(process.env.PORT||8787);
const output=process.env.TAKT_SHOTS||'.checks/edges';
const interactive=process.argv.includes('--show');
fs.mkdirSync(output,{recursive:true});

async function fixtureSwitch() {
  const get=id=>document.getElementById(id);
  const tick=()=>new Promise(resolve=>requestAnimationFrame(resolve));
  while(!get('player')?.readyState || !get('busy')?.hidden) await tick();
  const test=document.createElement('div');
  test.id='fixtures';
  Object.assign(test.style,{position:'fixed',bottom:'2px',left:'50%',transform:'translateX(-50%)',
    display:'flex',background:'#eee',padding:'3px',borderRadius:'12px',zIndex:'100',maxWidth:'100%',
    flexWrap:'wrap',justifyContent:'center'});
  const cases={demo:'Демо',worst:'Максимум',empty:'Пусто',one:'Одна',many:'1 000'};
  const selected=new URLSearchParams(location.search).get('data')||'demo';
  for(const [key,name] of Object.entries(cases)) {
    const button=document.createElement('button');
    button.textContent=name;
    Object.assign(button.style,{background:key===selected?'white':'none',borderRadius:'10px',font:'12px system-ui',padding:'4px 8px'});
    button.onclick=()=>{location.search='?data='+key};
    test.append(button);
  }
  document.body.append(test);
  const file=(id,blob,name)=>{
    const transfer=new DataTransfer();
    transfer.items.add(new File([blob],name,{type:blob.type}));
    get(id).files=transfer.files;get(id).dispatchEvent(new Event('change'));
  };
  if(selected!=='demo') {
    const label='Интервью_с_Александрой_Вишневской-Ковальчик_университетское_телевидение_2025_переозвучка_версия-12_финал';
    const source=await (await fetch('/example/source.mp4')).blob();
    file('video',source,label+'.mp4');
    while(!get('busy').hidden) await tick();
    get('title').value={worst:'Путешествие по Транссибирской магистрали летом 🚆',one:'Я',empty:'   ',many:'Новости университета'}[selected];
    get('title').dispatchEvent(new Event('input'));
    const first='00:00:00,000 --> 00:00:01,900\n';
    let data=first+'Я';
    if(selected==='worst') data=first+'Вместе с Александрой Вишневской-Ковальчик мы прошли от Москвы до Владивостока. Материалы на northwind-industries.test';
    if(selected==='many') {
      const stamp=i=>'00:'+String(Math.floor(i/600)).padStart(2,'0')+':'+String(Math.floor(i/10)%60).padStart(2,'0')+','+i%10+'00';
      data=Array.from({length:1000},(_,i)=>[i+1,stamp(i)+' --> '+stamp(i+1),'Реплика № '+(i+1)].join('\n')).join('\n\n');
    }
    if(selected!=='empty') file('srt',new Blob([data],{type:'text/plain'}),label+'_субтитры.srt');
    if(selected==='empty') get('trim').click();
  }
  await tick();await tick();
  test.dataset.ready=selected;
}

async function run(browser) {
  const page=await browser.newPage({viewport:{width:1280,height:850}});
  page.setDefaultTimeout(9000);
  const errors=[],broken=[];
  page.on('pageerror',e=>errors.push(String(e)));
  page.on('domcontentloaded',()=>page.evaluate(fixtureSwitch).catch(e=>errors.push(e.message)));
  const load=async key=>{
    await page.goto(base+'/?data='+key);
    await page.waitForSelector('#fixtures[data-ready='+key+']');
  };
  const shot=async key=>page.screenshot({path:path.join(output,key+'.png'),fullPage:true});
  await load('demo');
  if(interactive) {
    await page.waitForEvent('close',{timeout:0});
    return;
  }
  for(const key of ['demo','worst','empty','one','many']) {
    if(key!=='demo') await load(key);
    if(key==='many') {
      await page.click('#editSubs');
      assert.equal(await page.locator('#cueList li').count(),1000);
      await page.locator('#cueList li').last().scrollIntoViewIfNeeded();
      await page.click('#cancelCues');
    }
    if(key==='empty') {
      await page.click('#submit');
      assert.match(await page.innerText('#message'),/заголовок/);
      await page.click('#editSubs');
      assert.equal(await page.locator('#cueList li').count(),0);
      await page.click('#cancelCues');
    }
    for(const [w,size] of [[1280,16],[320,16],[2560,16],[390,32]]) {
      await page.setViewportSize({width:w,height:w>1500?1200:850});
      await page.evaluate(n=>document.documentElement.style.fontSize=n+'px',size);
      await page.waitForTimeout(120);
      if(['demo','worst'].includes(key)) await shot(key+w);
      const result=await page.evaluate(()=>{
        const get=id=>document.getElementById(id);
        const box=id=>get(id).getBoundingClientRect();
        const issues=[];
        if(document.documentElement.scrollWidth>innerWidth) issues.push('page scrolls horizontally');
        if(box('clear').right>innerWidth) issues.push('clear button hidden');
        if(!get('subText').hidden && !get('headText').hidden && box('headText').bottom>=box('subText').top) issues.push('title collision');
        if(box('framing').left<document.querySelector('.modes').getBoundingClientRect().right) issues.push('frame overlaps');
        if(get('srtname').scrollWidth>get('srtname').clientWidth && !get('srtname').title) issues.push('subtitle name inaccessible');
        return issues;
      });
      if(result.length) broken.push([key,w,...result]);
    }
  }
  await page.setViewportSize({width:1024,height:800});
  await page.evaluate(()=>document.documentElement.style.fontSize='16px');
  await load('demo');
  for(const [name,data,part] of [['empty.mp4','','Выберите'],['bad.mp4','not a video','прочитать'],['film.avi','bad','Выберите']]) {
    await page.locator('#video').setInputFiles({name,mimeType:'video/mp4',buffer:Buffer.from(data)});
    await page.waitForFunction(t=>document.querySelector('#message').innerText.includes(t),part);
    assert.equal(await page.inputValue('#title'),'Выше облаков');
    assert(await page.isEnabled('#submit'));
  }
  // A narrow desktop panel still has room for the three decisions in the demo.
  await page.setViewportSize({width:759,height:682});
  await page.click('#examples');await page.click('#speech');
  await page.waitForFunction(()=>document.querySelector('#trimInfo').innerText.includes('1,53'));
  const labelOK=await page.getByRole('button',{name:/Джеймс об учёбе\.srt/}).count()===1;
  await page.click('#review');
  const list=page.locator('#pauseList');
  const decisions=list.locator('.decision');
  const fits=await list.evaluate(el=>el.scrollHeight<=el.clientHeight+1);
  await decisions.nth(1).focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>document.querySelector('#reviewTotal').innerText.includes('14,03'));
  const focusOK=await decisions.nth(1).evaluate(el=>el===document.activeElement);
  await shot('keyboard');
  assert.deepEqual({labelOK,fits,focusOK},{labelOK:true,fits:true,focusOK:true});
  // A demo tab can remain open longer than the one-hour server cache.
  await page.route('**/jobs/*/plan',route=>route.fulfill({
    status:410,json:{error:'Задание устарело.'}
  }), {times:1});
  await page.locator('#padding').press('ArrowRight');
  await page.waitForFunction(()=>!document.querySelector('#reviewDone').disabled);
  assert.match(await page.innerText('#paddingOut'),/0,25/);
  assert.match(await decisions.nth(1).innerText(),/Сократить/);
  await page.click('#reviewDone');
  await page.click('#submit');
  await page.waitForSelector('#mp4');
  await page.route('**/jobs/*/result.srt?download',route=>route.fulfill({
    status:404,json:{error:'Файл больше недоступен.'}
  }), {times:1});
  await page.click('#captions');
  await page.waitForSelector('#submit');
  assert.match(await page.innerText('#message'),/Соберите ролик/);
  assert.equal(await page.inputValue('#title'),'Джеймс об учёбе');
  await page.click('#submit');
  await page.waitForSelector('#mp4');
  assert.match(await page.innerText('#trimInfo'), /2 склейки/);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify(broken));
  assert.equal(broken.length,0,'Layout issues detected');
  console.log('OK · empty, one, many, errors, long labels, zoom, layout, keyboard and expiry');
}
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:!interactive});
  try{await run(browser)}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
