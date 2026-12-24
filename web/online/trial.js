// A demo allowance per browser profile. Never store media or user identifiers.
// An IndexedDB transaction serializes the last check and debit across tabs.
const LIMIT=2;
const unavailable='Разрешите хранение данных для этого сайта и обновите страницу, чтобы собрать видео.';
const exhausted='Оба пробных экспорта использованы. Просмотр и скачивание готовых роликов доступны.';
const database='takt-trial';
let channel;
try { channel=new BroadcastChannel(database); } catch { /* Refresh on focus instead. */ }

function counter(debit=false) {
  return new Promise((resolve,reject)=>{
    let failed=false;
    const fail=()=>{ failed=true; reject(Error(unavailable)); };
    let open;
    try { open=indexedDB.open(database,1); } catch { return fail(); }
    open.onupgradeneeded=()=>open.result.createObjectStore('trial');
    open.onerror=open.onblocked=fail;
    open.onsuccess=()=>{
      const db=open.result;
      if(failed) return db.close();
      let tx;
      try { tx=db.transaction('trial',debit?'readwrite':'readonly'); }
      catch { db.close(); return fail(); }
      const store=tx.objectStore('trial');
      const read=store.get('exports');
      let left,denied=false;
      read.onsuccess=()=>{
        const used=read.result===undefined?0:read.result;
        if(!Number.isInteger(used) || used<0 || used>LIMIT) return tx.abort();
        left=LIMIT-used;
        if(!debit) return;
        if(!left) { denied=true; return; }
        store.put(used+1,'exports');
        left--;
      };
      tx.oncomplete=()=>denied?reject(Error(exhausted)):resolve(left);
      tx.onabort=fail;
      db.close();
    };
  });
}

let notify=()=>{};
let revision=0;
async function update() {
  const version=++revision;
  try {
    const left=await counter();
    if(version===revision) notify(left);
  } catch {
    if(version===revision) notify(null,unavailable);
  }
}

export const trial={
  watch(callback) {
    notify=callback;
    channel?.addEventListener('message',update);
    addEventListener('pageshow',update);
    addEventListener('focus',update);
    update();
  },

  async render(operation) {
    async function start() {
      if(!await counter()) throw Error(exhausted);
      return operation();
    }
    // Avoid spending minutes rendering a conflicting export in another tab.
    // The transaction still enforces the cap where Web Locks are unavailable.
    try {
      if(!navigator.locks) return await start();
      return await navigator.locks.request('takt-export',{ifAvailable:true},lock=>{
        if(!lock) throw Error('В другой вкладке уже идёт сборка. Дождитесь её завершения.');
        return start();
      });
    } finally { update(); }
  },

  async commit() {
    await counter(true);
    channel?.postMessage('exported');
  }
};
