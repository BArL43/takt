// No npm dependencies. Run with a recent Node using node --test tests/web.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {project, unproject, editPeaks, nextPosition} from '../web/timeline.js';
import {parseCues, serializeCues, fieldTime, parseTime} from '../web/cues.js';

const cuts = [[164,178],[231,251],[382,394]];

test('A seam shows the first surviving source frame',()=>{
  for(const [start,end] of cuts) {
    const t=project(start/30, cuts);
    assert(Math.abs(t-project((start+1)/30,cuts))<1e-10);
    assert(Math.abs(unproject(t,cuts)-end/30)<1e-10);
    assert.equal(nextPosition(start/30,cuts),end/30);
    assert.equal(nextPosition(end/30,cuts),end/30);
  }
});
test('Player preserves the moment when comparing the source to the result',()=>{
  assert(Math.abs(project(13.32,cuts)-11.78666667)<1e-6);
  for(const t of [0,4.1,6.3,9,12.01,13.91,14.9]) {
    assert(Math.abs(unproject(project(t,cuts),cuts)-t)<1e-6);
  }
});
test('Remove precisely the cut peaks',()=>{
  assert.deepEqual(editPeaks([1,2,3,4,5,6,7],[[0,1],[3,4],[6,7]]),[2,3,5,6]);
});
test('Editable SRT survives line endings, BOM, multiline cues and millisecond rounding',()=>{
  const data=parseCues('\uFEFF1\r\n00:00:02.900 --> 00:00:03,410\r\nДва\r\nслова');
  assert.deepEqual(data,[{start:2.9,end:3.41,text:'Два\nслова'}]);
  assert.deepEqual(parseCues(serializeCues(data)),data);
  assert.equal(fieldTime(59.9998),'01:00,000');
  assert.equal(parseTime('01:12,75'),72.75);
  assert.equal(parseTime('0:09'),9);
  assert.equal(parseTime('1:79'),null);
});
test('Invalid times and blank text never silently get exported',()=>{
  for(const text of ['','ops','00:00:00,000 --> 00:00:00,000\nX','00:00:01,000 --> 00:00:02,000\n\0']) {
    assert.throws(()=>parseCues(text));
  }
});
