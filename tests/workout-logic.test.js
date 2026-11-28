'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function extractFunction(name, nextName) {
  const start = html.indexOf(`  function ${name}(`);
  if (start < 0) throw new Error(`Cannot find function: ${name}`);
  const end = nextName
    ? html.indexOf(`  function ${nextName}(`, start + 1)
    : -1;
  if (nextName && end < 0) throw new Error(`Cannot find next function: ${nextName}`);
  return html.slice(start, end < 0 ? html.length : end).trim();
}

const productionCode = [
  `const clamp = (v,min,max) => Math.max(min,Math.min(max,v));`,
  extractFunction('completedSets', 'normalizeRecordedSet'),
  extractFunction('normalizeRecordedSet', 'collectWorkout'),
  extractFunction('recommendation', 'bodyVal'),
  `globalThis.__api = { completedSets, normalizeRecordedSet, recommendation };`
].join('\n\n');

const context = { console };
vm.createContext(context);
vm.runInContext(productionCode, context, { filename: 'production-workout-logic.js' });
const { completedSets, normalizeRecordedSet, recommendation } = context.__api;

let passed = 0;
let failed = 0;

function assert(name, condition, detail = '') {
  if (condition) {
    passed++;
    console.log(`PASS  ${name}`);
  } else {
    failed++;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function eq(name, actual, expected) {
  assert(name, actual === expected, `expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`);
}

// 1. RIR blank must be ignored even if reps are present.
{
  const ex = { unit: 'kg' };
  const r = normalizeRecordedSet(ex, 75, 12, '');
  eq('RIR blank: ignored flag', r.ignored, true);
  eq('RIR blank: stored reps becomes 0', r.set.reps, 0);
  eq('RIR blank: stored RIR is blank', r.set.rir, '');
  eq('RIR blank: not a completed set', completedSets({sets:[r.set]}).length, 0);
}

// 2. RIR present means completed.
{
  const ex = { unit: 'kg' };
  const r = normalizeRecordedSet(ex, 75, 12, '2');
  eq('RIR present: completed set', completedSets({sets:[r.set]}).length, 1);
}

// 3. RIR0 alone must not recommend lowering weight.
{
  const ex = {
    unit:'kg', min:8, max:12, step:5,
    sets:[
      {load:30,reps:10,rir:'2'},
      {load:30,reps:10,rir:'1'},
      {load:30,reps:10,rir:'0'}
    ]
  };
  const rec = recommendation(ex);
  assert('RIR0 alone: no actual lowering recommendation', rec.includes('RIR0だけを理由に減量しない') && !rec.includes('5〜10%'), rec);
  assert('RIR0 alone: stay at same weight', rec.includes('同重量'), rec);
}

// 4. Lat pulldown historical case: all reps above min, no lowering warning.
{
  const ex = {
    unit:'kg', min:8, max:12, step:5,
    sets:[
      {load:111,reps:12,rir:'1'},
      {load:111,reps:12,rir:'0'},
      {load:111,reps:10,rir:'0'}
    ]
  };
  const rec = recommendation(ex);
  assert('111kg 12/12/10 with RIR0: no actual lowering', rec.includes('RIR0だけを理由に減量しない') && !rec.includes('5〜10%'), rec);
}

// 5. All sets top + reserve = increase.
{
  const ex = {
    unit:'kg', min:8, max:12, step:5,
    sets:[
      {load:75,reps:12,rir:'2'},
      {load:75,reps:12,rir:'2'},
      {load:75,reps:12,rir:'1'}
    ]
  };
  const rec = recommendation(ex);
  assert('Top reps + reserve: suggest 80kg', rec.includes('80 kg'), rec);
}

// 6. All sets top but one RIR0 = stay.
{
  const ex = {
    unit:'kg', min:8, max:12, step:5,
    sets:[
      {load:30,reps:12,rir:'2'},
      {load:30,reps:12,rir:'1'},
      {load:30,reps:12,rir:'0'}
    ]
  };
  const rec = recommendation(ex);
  assert('Top reps with RIR0: do not increase', !rec.includes('35 kg'), rec);
  assert('Top reps with RIR0: stay same', rec.includes('同重量'), rec);
}

// 7. Load dropped mid-exercise = do not increase.
{
  const ex = {
    unit:'kg', min:8, max:12, step:5,
    sets:[
      {load:80,reps:12,rir:'2'},
      {load:75,reps:12,rir:'1'}
    ]
  };
  const rec = recommendation(ex);
  assert('Load drop: no next-weight increase', !rec.includes('85 kg'), rec);
  assert('Load drop: maintain first load across sets', rec.includes('最初の重量'), rec);
}

// 8. Leg press hard max 100kg.
{
  const ex = {
    unit:'kg', min:10, max:15, step:10, maxLoad:100,
    sets:[
      {load:100,reps:15,rir:'3'},
      {load:100,reps:15,rir:'2'},
      {load:100,reps:15,rir:'1'}
    ]
  };
  const rec = recommendation(ex);
  assert('Leg press max: never suggest 110kg', !rec.includes('110'), rec);
  assert('Leg press max: mention equipment limit', rec.includes('器具上限'), rec);
  assert('Leg press max: difficulty progression', rec.includes('下ろし3秒'), rec);
}

// 9. Bodyweight top reps = difficulty progression, not added weight.
{
  const ex = {
    unit:'自重', min:6, max:12, step:0,
    sets:[
      {load:0,reps:12,rir:'2'},
      {load:0,reps:12,rir:'2'},
      {load:0,reps:12,rir:'2'}
    ]
  };
  const rec = recommendation(ex);
  assert('Bodyweight top reps: difficulty progression', rec.includes('可動域') && rec.includes('テンポ'), rec);
}

// 10. Partial completion = no increase.
{
  const ex = {
    unit:'kg', min:8, max:12, step:5,
    sets:[
      {load:75,reps:12,rir:'2'},
      {load:75,reps:12,rir:'1'},
      {load:75,reps:0,rir:''}
    ]
  };
  const rec = recommendation(ex);
  assert('Partial completion: marked partial', rec.includes('一部実施'), rec);
  assert('Partial completion: no increase', !rec.includes('80 kg'), rec);
}

// 11. Legacy records remain stored, but a blank or missing RIR counts as unperformed.
{
  const valid = {load:75,reps:12,rir:0};
  const ex = {sets:[{load:75,reps:12,rir:''},{load:75,reps:12},valid]};
  eq('Legacy sets: only the set with recorded RIR counts', completedSets(ex).length, 1);
  eq('Legacy sets: stored repetitions remain intact', ex.sets[0].reps, 12);
  eq('Legacy sets: numeric RIR0 counts', completedSets(ex)[0], valid);
}

// 12. RIR4+ counts as reserve, and an increase respects the equipment limit.
{
  const ex = {name:'レッグプレス',unit:'kg',min:8,max:12,step:10,sets:[{load:95,reps:12,rir:'4+'}]};
  assert('RIR4+ at 95kg: cap the candidate at 100kg', recommendation(ex).includes('100 kg'), recommendation(ex));
  eq('Leg press input: clamp to equipment limit', normalizeRecordedSet({...ex,maxLoad:100},110,12,'4+').set.load, 100);
}

// 13. Lowering the load after an increase also blocks a progression.
{
  const sets = [75,85,80].map(load=>({load,reps:12,rir:'2'}));
  const rec = recommendation({unit:'kg',min:8,max:12,step:5,sets});
  assert('Load drop after ramp-up: no increase', rec.includes('最初の重量'), rec);
}

// 14. A first weighted set on an unconfigured extra requires a load.
{
  const ex = {unit:'kg',start:''};
  eq('Extra weight not entered: ignored', normalizeRecordedSet(ex,'',12,'2').ignored, true);
  eq('Extra weight explicitly entered: counted', normalizeRecordedSet(ex,'25',12,'2').ignored, false);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
