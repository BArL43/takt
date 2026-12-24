import {analyze,encode} from './engine.js';

// A fresh worker owns the whole filesystem. Terminating it also interrupts a
// synchronous WebAssembly call and drops the source, fonts and generated files.
self.onmessage=async({data:{source,options,engine,fonts}})=>{
  const progress=info=>postMessage({progress:info});
  const script=URL.createObjectURL(engine.script);
  try {
    const {default:create}=await import(script);
    const core=await create({wasmBinary:new Uint8Array(await engine.binary.arrayBuffer())});
    core.FS.writeFile('input',new Uint8Array(await source.arrayBuffer()),{canOwn:true});
    if(options.action==='analyze') return postMessage({result:analyze(core,progress)});
    core.FS.mkdir('/fonts');
    for(const [name,font] of fonts) {
      core.FS.writeFile('/fonts/'+name,new Uint8Array(await font.arrayBuffer()),{canOwn:true});
    }
    const result=encode(core,options,progress);
    postMessage({result},[result.bytes.buffer]);
  } catch(error) {
    const message=error.message;
    postMessage({error:/^[А-ЯЁ]/.test(message)?message:
      'Браузер не смог обработать видео. Попробуйте короткий MP4 в актуальной версии Chrome.'});
  } finally { URL.revokeObjectURL(script); }
};
