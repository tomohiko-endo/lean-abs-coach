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
  extractFunction('mergeSources', 'normalizeReportPreferences'),
  extractFunction('normalizeReportPreferences', 'normalizeState'),
  extractFunction('normalizeState', 'markRecordChanged'),
  extractFunction('cleanNumber', 'mergeHealthMeasurements'),
  extractFunction('avg', 'recentBodyWithWeight'),
  extractFunction('stepDay', 'renderSteps'),
  extractFunction('bodyCsv', 'generateReport'),
  html.slice(html.indexOf('  function generateReport(){'),html.indexOf('  const extraChoices=')),
  `globalThis.__api = { normalizeState, normalizeReportPreferences, generateReport, completedSets, normalizeRecordedSet, recommendation, parseHealthPayloads, consolidateBodyRows, applyHealthMeasurement, stepAverage, stepLabel, bodyCsv };`
].join('\n\n');

const reportElements = { '#reportText': {value:''}, '#markReport': {disabled:true} };
const context = { console, URLSearchParams, today:()=> '2026-12-09', $:s=>reportElements[s], planLabel:p=>p };
vm.createContext(context);
vm.runInContext(productionCode, context, { filename: 'production-workout-logic.js' });
const { normalizeState, normalizeReportPreferences, generateReport, completedSets, normalizeRecordedSet, recommendation, parseHealthPayloads, consolidateBodyRows, applyHealthMeasurement, stepAverage, stepLabel, bodyCsv } = context.__api;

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

// 15. Walk totals use one value per day, including an explicit zero.
{
  const readings = parseHealthPayloads([
    'type=weight&value=62&date=2026-12-08',
    'type=fat&value=0.15&date=2026-12-08',
    'type=steps&value=8000&date=2026-12-08',
    'type=steps&value=7200&date=2026-12-08',
    'type=steps&value=12.5&date=2026-12-08',
    'type=steps&value=0&date=2026-12-09',
    'type=steps&value=6500&date=2026-12-07'
  ].join('\n'));
  eq('Mixed payload: same date overwrites steps with last valid count', readings[1].steps, 7200);
  eq('Mixed payload: weight is preserved', readings[1].weight, 62);
  eq('Mixed payload: fat ratio is converted as before', readings[1].fat, 15);
  eq('Steps-only payload: measured zero stays zero', readings[2].steps, 0);
  eq('Steps-only payload: no artificial weight', readings[0].weight, null);
  eq('JSON payload also accepts steps', parseHealthPayloads('{"measurements":[{"date":"2026-12-08","steps":6500}]}')[0].steps, 6500);
  for (const line of [
    'type=steps&value=6500', 'type=steps&value=6500&date=2026-02-30',
    'type=steps&value=-1&date=2026-12-08', 'type=steps&value=&date=2026-12-08',
    'type=steps&value=1,000&date=2026-12-08', 'type=steps&value=9007199254740992&date=2026-12-08'
  ]) eq('Rejected steps input: '+line, parseHealthPayloads(line).length, 0);
}

// 16. Same-date import updates only provided fields and preserves partial status.
{
  const existing = {id:1,date:'2026-12-09',weight:62,fat:15,waist:72,calories:2500,memo:'既存のメモ',source:'手入力'};
  const [steps] = parseHealthPayloads('type=steps&value=6500&date=2026-12-09');
  const apply = (date)=>applyHealthMeasurement(existing,steps,date);
  eq('Steps import marks a changed record', apply('2026-12-09'), true);
  eq('An unchanged repeat import does not reopen the report', apply('2026-12-09'), false);
  eq('Steps-only import preserves all existing metrics and memo', [existing.weight,existing.fat,existing.waist,existing.calories,existing.memo].join('/'), '62/15/72/2500/既存のメモ');
  eq('Today is stored as partial', existing.stepsPartial, true);
  eq('Yesterday stays partial when it was never reimported', stepLabel(existing,'2026-12-10').includes('途中経過'), true);
  eq('Reimport after midnight finalizes even the same count', apply('2026-12-10'), true);
  eq('A subsequent weight-only import retains steps and status', applyHealthMeasurement(existing,{date:existing.date,weight:61},'2026-12-10') && existing.steps===6500 && existing.stepsPartial===false, true);
  const rows = consolidateBodyRows([existing,{id:2,date:existing.date,steps:0,stepsPartial:true},{id:3,date:'2026-12-08',weight:62}]);
  eq('Legacy record remains without step samples', rows[0].steps, undefined);
  eq('Duplicate same-day rows use the newest valid steps', rows[1].steps, 0);
  eq('Duplicate same-day rows use the matching partial flag', rows[1].stepsPartial, true);
  eq('JSON round-trip retains step metadata', JSON.parse(JSON.stringify(rows))[1].stepsPartial, true);
  assert('CSV appends steps and partial status without losing the old columns', bodyCsv(rows).includes('importedAt,steps,stepsPartial') && bodyCsv(rows).endsWith('"0","true"'));
}

// 17. Averages cover the previous calendar days and use completed samples only.
{
  const rows = [
    {date:'2026-11-08',steps:100000},{date:'2026-11-09',steps:9000},
    {date:'2026-12-01',steps:8000},{date:'2026-12-02',steps:6000},
    {date:'2026-12-05',steps:0},{date:'2026-12-06',steps:9500,stepsPartial:true},
    {date:'2026-12-07',weight:62},{date:'2026-12-09',steps:10000},
    {date:'2026-12-10',steps:10000}
  ];
  const short = stepAverage(rows,'2026-12-09',7);
  const long = stepAverage(rows,'2026-12-09',30);
  eq('7-day average excludes missing days, today and stale partial days', short.mean, 3000);
  eq('7-day count includes measured zero', short.count, 2);
  eq('30-day average includes exactly the previous 30 calendar days', long.mean, 5750);
  eq('30-day sample count', long.count, 4);
  eq('No readings gives null, not zero', stepAverage([],'2026-12-09',7).mean, null);
}

// 18. Report phase and a saved note are explicit, optional and backward compatible.
{
  const roller = {name:'腹筋ローラー',unit:'自重',min:6,max:12,step:0,
    sets:[1,1,1].map(rir=>({load:0,reps:15,rir:String(rir)}))};
  const workout = {date:'2026-12-09',plan:'B',exercises:[roller],reportRevision:1};
  const legacy = {workouts:[workout],body:[],settings:{rememberLast:false},reportRevision:1,reportThrough:0};
  const before = JSON.stringify(legacy.workouts);
  context.state=normalizeState(legacy);
  context.reportPreviewRevision=null;
  eq('Legacy report: neutral default', context.state.settings.reportPreferences.phase, '');
  eq('Legacy report: unchanged workout records', JSON.stringify(context.state.workouts),before);
  eq('Legacy report: generate', generateReport(),true);
  assert('Legacy report does not assert lean bulk', !reportElements['#reportText'].value.includes('リーンバルク'));
  assert('Legacy report preserves generic recommendation', reportElements['#reportText'].value.includes('可動域'));
  context.state.settings.reportPreferences=normalizeReportPreferences({phase:'維持・リコンプ',notes:[{name:'腹筋ローラー',note:'同じテンポで継続'}]});
  context.state=normalizeState(JSON.parse(JSON.stringify(context.state)));
  eq('Report preference survives JSON round trip', context.state.settings.reportPreferences.phase,'維持・リコンプ');
  generateReport();
  const report=reportElements['#reportText'].value;
  assert('Selected phase appears', report.includes('現在の方針：維持・リコンプ'));
  assert('Explicit note overrides difficulty recommendation', report.includes('同じテンポで継続') && !report.includes('可動域'));
  eq('Generating report does not mark records reported',context.state.reportThrough,0);
  eq('Generating report does not alter workout records',JSON.stringify(context.state.workouts),before);
  context.state.settings.reportPreferences=normalizeReportPreferences({phase:'',notes:[{name:'腹筋ローラー',note:'  '}]});
  generateReport();
  assert('Cleared note restores recommendation', reportElements['#reportText'].value.includes('可動域') && !reportElements['#reportText'].value.includes('同じテンポ'));
  context.state.reportThrough=1;
  eq('Already reported records remain excluded',generateReport(),false);
  eq('No new record disables mark',reportElements['#markReport'].disabled,true);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
