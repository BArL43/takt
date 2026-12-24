import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseCues,serializeCues} from '../web/cues.js';
import {planEdit, retime, readSilences, track, assTime} from '../web/online/plan.js';

const audio={frames:447,audio:true,peaks:[],silences:{
  '-42':[[5.26256,6.15098],[7.60915,8.58165],[12.5623,13.3521]],
  '-35':[[5.25096,6.15108],[7.47869,8.58192],[12.5324,13.3535],[14.753,121]],
  '-28':[[5.20365,6.17983],[7.46035,8.61208],[9.05504,9.86819],[12.507,13.3536]]
}};
const speech=name=>readFileSync(new URL('../real-speech/'+name+'.srt',import.meta.url),'utf8');
const original=parseCues(speech('before'));

test('Three cuts, quiet consonant warning and all 8 captions match native FFmpeg',()=>{
  const plan=planEdit(audio);
  assert.deepEqual(plan.ranges,[[164,178],[231,251],[382,394]]);
  assert.equal(plan.after,401/30);
  assert.deepEqual(plan.pauses.map(p=>p.sensitive),[false,true,false]);
  assert.equal(serializeCues(retime(original,447,plan.ranges)).trim(),speech('after').trim());
  const fixed=planEdit(audio,{keep:[plan.pauses[1].id_ms]});
  assert.equal(fixed.after,421/30);
  assert.equal(serializeCues(retime(original,447,fixed.ranges)).trim(),speech('keep-second').trim());
  assert.equal(planEdit(audio,{threshold_db:-42}).ranges.length,2);
  assert.equal(planEdit(audio,{threshold_db:-28}).ranges.length,4);
});
test('Cuts merge, round inward, keep speech margins, skip silence-only videos',()=>{
  const make=s=>({...audio,frames:120,silences:{'-35':s,'-42':[]}});
  assert.deepEqual(planEdit(make([[3,6],[0,.5],[.4,1.01]])).ranges,[[0,24],[96,120]]);
  assert.deepEqual(planEdit(make([[0,5]])).ranges,[]);
  assert.deepEqual(planEdit(make([[1,1.8]]),{padding_ms:400}).ranges,[]);
  assert.deepEqual(planEdit(make([[1,1.8]])).ranges,[[36,48]]);
  assert.deepEqual(planEdit({...audio,audio:false,silences:{}}).ranges,[]);
});
test('FFmpeg metadata closes trailing silence at video end',()=>{
  const s='frame:0\nlavfi.silence_start=0\nlavfi.silence_end=1.4\nlavfi.silence_start=2.875\n';
  assert.deepEqual(readSilences(s,120),[[0,1.4],[2.875,4]]);
});
test('Overlapping, removed and out-of-range cues share one integer clock',()=>{
  const cue=(start,end)=>({start,end,text:'X'});
  assert.deepEqual(retime([cue(0,2),cue(1.2,1.7),cue(1.2,3),cue(2,4.3),cue(6,7)],120,[[31,61]]),
    [cue(0,1.033),cue(1.033,2),cue(1.033,3)]);
  assert.equal(assTime(6.333),'0:00:06.33');
  assert.equal(assTime(11.787),'0:00:11.80');
});
test('Title and SRT content cannot insert ASS events or overrides',()=>{
  const output=track({title:'{\u005cpos(0,0)}\nDialogue: hello',style:'paper',title_seconds:3},
    [{start:.25,end:1,text:'{\\i1}Текст\nслова'}]);
  assert.equal((output.match(/^Dialogue:/gm)||[]).length,2);
  assert(!output.includes('{'));
  assert.match(output,/0:00:03.00,Head/);
  assert.match(output,/Текст\\Nслова/);
  assert.match(output,/Liberation Serif/);
});
