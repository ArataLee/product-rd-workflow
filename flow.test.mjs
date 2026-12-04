import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyStatus, session } from './flow.mjs';

// Deterministic protocol tests. These child IDs and votes are fixtures, not live Pi runs.
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'rd-flow-')); t.after(()=>rmSync(root,{recursive:true,force:true}));
  const cmd=(op,arg,extra)=>session(root,op,arg,extra);
  cmd('init','交班时需要知道未完成什么');
  const next=()=>cmd('next'), send=data=>cmd('apply',{token:next().token,...data});
  const interview=(kind='BASELINE',text='夜班能看到上一班未完成事项；只显示未完成项')=>send({author:{run:'pm',kind,text}});
  const confirm=()=>cmd('confirm',interview().confirmVersion);
  const votes=()=>['product','engineering','qa','monitor','specialist'].map(role=>({role,run:`fresh-${role}`,decision:'APPROVE',evidence:'test evidence'}));
  const pass=()=>send({votes:votes()});
  const monitor={run:'checkpoint',decision:'APPROVE',evidence:'scope matches'};
  const produce=extra=>send({monitor,author:{run:'writer',kind:'READY',text:'fixture artifact',...extra}});
  function untilBuild() { confirm(); pass(); produce(); pass(); produce(); pass(); produce({caseIds:['T1','T2']}); pass(); }
  function build() { untilBuild(); mkdirSync(join(root,'app')); writeFileSync(join(root,'app','main'),'initial'); produce(); pass(); }
  return {root,cmd,next,send,interview,confirm,votes,pass,produce,untilBuild,build,monitor};
}

test('multiple interview rounds wait for actual answers and exact-version confirmation',t=>{
  const f=fixture(t); f.interview('ASK_USER','谁交给谁？');
  assert.throws(f.next,/No dispatch: user/); assert.throws(()=>f.cmd('confirm','yes'));
  f.cmd('answer','值班护士交给下一班护士'); const first=f.interview();
  assert.throws(f.next,/confirmation/); f.cmd('answer','纠正：仅夜班');
  const revised=f.interview('BASELINE','仅夜班的未完成事项');
  assert.throws(()=>f.cmd('confirm',first.confirmVersion)); f.cmd('confirm',revised.confirmVersion);
  assert.equal(f.next().phase,'review'); assert.equal(f.cmd('status').dialogue.length,2);
  assert.equal(f.cmd('status').request,'交班时需要知道未完成什么');
});

test('missing seats, missing evidence, repeated reviewer, author self-vote and old packets cannot approve',t=>{
  const f=fixture(t); f.confirm(); const v=f.votes(), token=f.next().token;
  for (const bad of [v.slice(1),[...v.slice(1),v[1]],v.map(x=>({...x,run:'same'})),v.map(x=>({...x,run:'pm'})),v.map(x=>({...x,evidence:' '}))])
    assert.throws(()=>f.send({votes:bad}));
  f.pass(); assert.throws(()=>f.cmd('apply',{token,votes:v}),/Stale/);
  assert.equal(f.next().stage,'prd');
});

test('4/5 returns baseline for correction and a new human confirmation; no vote carries over',t=>{
  const f=fixture(t); f.confirm(); const old=f.next().token, votes=f.votes();
  votes[3].decision='REVISE'; f.send({votes}); assert.equal(f.next().phase,'discover');
  f.confirm(); assert.notEqual(f.next().token,old); assert.throws(()=>f.cmd('apply',{token:old,votes:f.votes()}));
});

test('monitor veto blocks author handoff; reopen cannot skip prerequisites',t=>{
  const f=fixture(t); f.confirm(); f.pass(); f.send({monitor:{...f.monitor,decision:'REVISE'}});
  assert.throws(f.next,/blocked/); assert.throws(()=>f.cmd('reopen','build','jump'));
  f.cmd('reopen','prd','clarified dispatch'); assert.equal(f.next().stage,'prd');
});

test('host authorization rejects premature dispatch, tampered packet, and stale author requests',t=>{
  const f=fixture(t); const early=f.next(); assert.throws(()=>f.cmd('authorize','build',early.token));
  f.untilBuild(); const b=f.next(); assert.equal(f.cmd('authorize','build',b.token),true);
  writeFileSync(join(f.root,b.packet),'{}'); assert.throws(()=>f.cmd('authorize','build',b.token),/changed/);
  f.cmd('reopen','design','input changed'); assert.throws(()=>f.cmd('authorize','build',b.token)); assert.equal(f.cmd('status').approved.length,2);
});

test('cannot review an empty build or accept a changed build',t=>{
  const f=fixture(t); f.untilBuild(); assert.throws(()=>f.produce(),/No build files/);
  mkdirSync(join(f.root,'app')); const path=join(f.root,'app','main'); writeFileSync(path,'v1'); f.produce();
  writeFileSync(path,'v2'); assert.throws(f.pass,/Build changed/);
  f.cmd('reopen','build','review v2'); f.produce(); f.pass(); writeFileSync(path,'v3'); assert.throws(f.next,/Build changed/);
});

test('every approved case needs an actual pass; failed execution requires repair and retest',t=>{
  const f=fixture(t); f.build(); const ok={id:'T1',status:'PASS',evidence:'observed on entry point'};
  assert.throws(()=>f.produce({checks:[ok]}),/E2E evidence/);
  f.produce({checks:[ok,{...ok,id:'T2',status:'FAIL'}]}); assert.throws(f.next,/blocked/);
  f.cmd('reopen','build','T2 mismatch'); assert.equal(f.cmd('status').feedback.evidence.checks[1].status,'FAIL');
  f.produce(); f.pass(); f.produce({checks:[ok,{...ok,id:'T2'}]});
  assert.equal(f.next().stage,'e2e'); assert.equal(f.next().phase,'review'); f.pass(); assert.equal(f.cmd('status').phase,'done');
  assert.throws(f.next,/done/); f.cmd('reopen','baseline','user changed scope'); assert.equal(f.cmd('status').approved.length,0);
});

test('CLI importer does not accept hand-written vote arrays or unfinished workflow status',t=>{
  const f=fixture(t); assert.throws(()=>applyStatus(f.root,{votes:f.votes()}));
  assert.throws(()=>applyStatus(f.root,{state:'running',mode:'workflow',cwd:f.root}));
});

test('import binds a review to this script, cwd, packet and five completed child IDs',t=>{
  const f=fixture(t); f.confirm(); const args=f.next(), votes=f.votes();
  const scriptDigest=createHash('sha256').update(readFileSync(new URL('./agents.js',import.meta.url))).digest('hex');
  const status={cwd:f.root,mode:'workflow',state:'complete',workflow:{args,scriptDigest,value:{token:args.token,votes}},
    steps:votes.map(v=>({workflowKey:v.role,status:'completed',runId:v.run}))};
  assert.throws(()=>applyStatus(f.root,{...status,cwd:join(f.root,'other')}),/Wrong/);
  assert.throws(()=>applyStatus(f.root,{...status,workflow:{...status.workflow,scriptDigest:'wrong'}}),/Wrong script/);
  assert.throws(()=>applyStatus(f.root,{...status,steps:status.steps.slice(1)}),/child evidence/);
  assert.equal(applyStatus(f.root,status).stage,'prd'); assert.throws(()=>applyStatus(f.root,status),/Unexpected/);
});
