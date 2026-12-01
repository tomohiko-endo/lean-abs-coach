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
  extractFunction('mergeSources', 'consolidateBodyRows'),
  extractFunction('consolidateBodyRows', 'normalizeState'),
  extractFunction('normalizeState', 'markRecordChanged'),
  extractFunction('completedSets', 'normalizeRecordedSet'),
  extractFunction('normalizeRecordedSet', 'collectWorkout'),
  extractFunction('recommendation', 'bodyVal'),
  extractFunction('avg', 'recentBodyWithWeight'),
  extractFunction('shiftDate', 'assessBulk'),
  extractFunction('isReportPending', 'generateReport'),
  `globalThis.__api = { completedSets, normalizeRecordedSet, recommendation, normalizeState,
    setRirLabel, bodyPeriodStats, bodyTrendLines, selectReportRows, isReportPending };`
].join('\n\n');

const context = { console };
vm.createContext(context);
vm.runInContext(productionCode, context, { filename: 'production-workout-logic.js' });
const { completedSets, normalizeRecordedSet, recommendation, normalizeState,
  setRirLabel, bodyPeriodStats, bodyTrendLines, selectReportRows, isReportPending } = context.__api;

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

// 11. Blank RIR is unperformed before legacy records receive their saved-set status.
{
  const valid = {load:75,reps:12,rir:0};
  const ex = {sets:[{load:75,reps:12,rir:''},{load:75,reps:12},valid]};
  eq('Before migration: only the set with recorded RIR counts', completedSets(ex).length, 1);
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

// 15. Legacy migration retains values, supports correction, and never confirms an increase.
{
  const stored={workouts:[{exercises:[{unit:'kg',min:8,max:12,step:5,sets:[
    {load:75,reps:12,rir:''},{load:75,reps:12},{load:75,reps:0,rir:''}
  ]}]}],body:[]};
  const ex=normalizeState(stored).workouts[0].exercises[0];
  eq('Migration: positive-rep legacy sets count', completedSets(ex).length, 2);
  eq('Migration: blank and absent RIR are unknown', completedSets(ex).map(setRirLabel).join(','), 'RIR不明,RIR不明');
  ex.sets.pop();
  assert('Unknown RIR blocks a weight increase', !recommendation(ex).includes('80 kg'), recommendation(ex));
  ex.sets[0].performed=false;
  const edited=normalizeState(JSON.parse(JSON.stringify(stored))).workouts[0].exercises[0];
  eq('Explicitly unperformed persists across reload', completedSets(edited).length, 1);
  eq('Correction keeps the original repetitions', edited.sets[0].reps, 12);
  edited.sets[0].performed=true;
  eq('Can restore performed status without inventing RIR', setRirLabel(completedSets(edited)[0]), 'RIR不明');
}

{
  const leg={name:'レッグプレス',unit:'kg',min:10,max:15,step:10};
  const rec=(reps,rir)=>recommendation({...leg,sets:reps.map((value,i)=>({load:100,reps:value,rir:rir[i]}))});
  assert('Equipment cap + RIR0: continue and improve reserve', /100 kg.*同重量・同難度.*RIR改善/.test(rec([15,15,15],['2','1','0'])));
  assert('Equipment cap below top: build reps', /100 kg.*回数を伸ばす/.test(rec([15,13,12],['2','1','0'])));
  assert('Equipment cap below minimum: review before reducing', /100 kg.*下限未満が続く場合.*減量/.test(rec([12,10,9],['2','1','0'])));
  const roller={name:'腹筋ローラー',unit:'自重',min:6,max:12,sets:[{load:0,reps:12,rir:'0'}]};
  assert('Bodyweight + RIR0: no weight advice', /同じ難度.*RIR改善/.test(recommendation(roller)) && !/重量|増量|減量/.test(recommendation(roller)));
  const lateral={name:'ダンベル・サイドレイズ',unit:'kg/片手',min:12,max:20,step:1,sets:[10,9,8].map(reps=>({load:5,reps,rir:'1'}))};
  assert('Saved lateral-raise targets use the new range for advice', /合計回数/.test(recommendation(lateral)) && !recommendation(lateral).includes('減量'));
}

{
  const end='2026-12-01';
  const rows=[
    {id:1,date:'2026-08-01'}, {id:2,date:'2026-09-03'}, {id:3,date:'2026-11-01'},
    {id:4,date:'2026-11-02'}, {id:5,date:'2026-11-24',weight:58,fat:17},
    {id:6,date:'2026-11-25',weight:60}, {id:7,date:'2026-12-01',fat:15},
    {id:8,date:'2026-12-01',weight:62}, {id:9,date:'2026-12-02',weight:99}
  ];
  eq('Latest uses workout date and newest same-day ID', selectReportRows(rows.slice(0,-1).reverse(),{period:'latest'},end,-1)[0].id, 8);
  for(const [period,expected] of [['7','6,7,8'],['30','4,5,6,7,8'],['90','2,3,4,5,6,7,8'],['all','1,2,3,4,5,6,7,8,9'],['custom','5,6']]){
    const range={period,start:'2026-11-24',end:'2026-11-25'};
    eq('Report period '+period, selectReportRows(rows,range,end,-1).map(row=>row.id).join(','), expected);
  }
  const statsRows=normalizeState({workouts:[],body:rows}).body;
  const {start,previousEnd,metrics}=bodyPeriodStats(statsRows,end,7);
  eq('Calendar window includes both endpoints', start+'/'+previousEnd, '2026-11-25/2026-11-24');
  eq('Weight mean uses only measured days', metrics.weight.mean, 61);
  eq('Weight change from preceding period', metrics.weight.delta, 3);
  eq('Fat change uses percentage points and independent count', metrics.fat.delta+'/'+metrics.fat.count, '-2/1');
  eq('Same-date measurements do not double count', metrics.weight.count, 2);
  assert('Small samples show low confidence', bodyTrendLines(statsRows,end).some(line=>line.includes('信頼性が低い')));
  eq('30-day statistics use calendar days', bodyPeriodStats(statsRows,end,30).start, '2026-11-02');

  const marked={id:1,date:end,reportRevision:4,reportedRevision:4};
  const unreported={id:2,date:end,reportRevision:3};
  const revised={id:3,date:end,reportRevision:5,reportedRevision:4};
  assert('Legacy report watermark is retained', !isReportPending(unreported,3));
  eq('Pending report keeps excluded records and later revisions', selectReportRows([marked,unreported,revised],{period:'pending'},end,2).map(row=>row.id).join(','), '2,3');
  const normalized=normalizeState({body:[{...marked,weight:60}],workouts:[]});
  assert('Body normalization retains report confirmation', !isReportPending(normalized.body[0],-1));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
