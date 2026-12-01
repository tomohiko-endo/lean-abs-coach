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
  extractFunction('legacyRirSets', 'historyRecommendation'),
  extractFunction('historyRecommendation', 'reportWorkoutLines'),
  extractFunction('reportWorkoutLines', 'renderLegacyControls'),
  extractFunction('mergeSources', 'consolidateBodyRows'),
  extractFunction('consolidateBodyRows', 'normalizeState'),
  extractFunction('avg', 'recentBodyWithWeight'),
  extractFunction('calendarRows', 'bodyAverageLines'),
  extractFunction('bodyAverageLines', 'reportSelection'),
  extractFunction('reportSelection', 'assessBulk'),
  `const planLabel = plan => plan;`,
  `globalThis.__api = { completedSets, normalizeRecordedSet, recommendation, legacyRirSets, reportWorkoutLines, calendarRows, bodyAverageLines, reportSelection };`
].join('\n\n');

const context = { console };
vm.createContext(context);
vm.runInContext(productionCode, context, { filename: 'production-workout-logic.js' });
const { completedSets, normalizeRecordedSet, recommendation, legacyRirSets, reportWorkoutLines, calendarRows, bodyAverageLines, reportSelection } = context.__api;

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


{
  const ex={name:'レッグプレス',unit:'kg',min:10,max:15,step:10,sets:[{load:100,reps:15,rir:'2'},{load:100,reps:15,rir:'1'},{load:100,reps:15,rir:'0'}]};
  const rec=recommendation(ex);
  assert('Equipment max with RIR0: cap and reserve first',rec.includes('器具上限 100')&&rec.includes('RIR1〜2')&&!rec.includes('110'),rec);
}
{
  const ex={name:'ロー',unit:'kg',min:8,max:12,step:2,sets:[{load:18,reps:12,rir:''},{load:18,reps:12,rir:'2'},{load:18,reps:0,rir:''}]};
  const w={date:'2026-11-23',plan:'B',exercises:[ex]};
  eq('Legacy candidates exclude new empty sets',legacyRirSets(ex).length,1);
  assert('Unknown legacy clearly separated',reportWorkoutLines(w).join(' ').includes('実施未確認'));
  eq('Unknown legacy not counted as completed',completedSets(ex).length,1);
  ex.sets[0].legacyStatus='confirmed';
  const confirmed=reportWorkoutLines(w).join(' ');
  assert('Confirmed legacy retains unknown RIR',confirmed.includes('RIR不明・実施確認済み')&&confirmed.includes('自動判定保留'));
  eq('Confirmation preserves original RIR',ex.sets[0].rir,'');
  ex.sets[0].legacyStatus='skipped';
  assert('Skipped legacy not reported',!reportWorkoutLines(w).join(' ').includes('旧記録'));
}
{
  const rows=[{date:'2026-11-24',weight:100},{date:'2026-11-25',weight:60,fat:15},{date:'2026-12-01',weight:62},{date:'2026-12-01',weight:64},{date:'2026-12-02',weight:100}];
  eq('7-day calendar includes boundary and excludes future',calendarRows(rows,7,'2026-12-01').length,3);
  const lines=bodyAverageLines(rows,'2026-12-01').join(' ');
  assert('Calendar average deduplicates and reports independent counts',lines.includes('62.00kg（2/7日測定）')&&lines.includes('15.00%（1/7日測定）'),lines);
  assert('No measurement is not zero',bodyAverageLines([],'2026-12-01').join(' ').includes('データなし'));
  const data=[{date:'2026-11-25',reportRevision:1},{date:'2026-12-01',reportRevision:2},{date:'2026-10-01',reportRevision:3}];
  eq('Pending reports include old updated record',reportSelection(data,[],'pending','2026-12-01',1).workouts.length,2);
  eq('Date range includes already reported records',reportSelection(data,[],'7','2026-12-01',1).workouts.length,2);
  eq('30-day date range',reportSelection(data,[],'30','2026-12-01',1).workouts.length,2);
  eq('90-day date range',reportSelection(data,[],'90','2026-12-01',1).workouts.length,3);
  eq('All period ignores report revision',reportSelection(data,[],'all','2026-12-01',99).workouts.length,3);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
