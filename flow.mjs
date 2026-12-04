import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const stages = ['baseline','prd','design','cases','build','e2e'];
const seats = ['product','engineering','qa','monitor','specialist'];
const hash = data => createHash('sha256').update(data).digest('hex');
const digest = value => hash(JSON.stringify(value));
const need = (condition, msg) => { if (!condition) throw Error(msg); };
const text = value => typeof value === 'string' && value.trim().length > 0;
function buildHash(root) {
  const files = [];
  function walk(dir, prefix) {
    for (const f of readdirSync(dir, {withFileTypes:true}).sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      const key = prefix + f.name, path = join(dir, f.name);
      if (f.isDirectory()) walk(path, key+'/');
      else { need(f.isFile(), 'app/ cannot contain links or special files'); files.push([key,hash(readFileSync(path))]); }
    }
  }
  if (existsSync(join(root,'app'))) walk(join(root,'app'), '');
  need(files.length, 'No build files in app/');
  return digest(files);
}
function packet(s) {
  return {revision:s.audit.length, phase:s.phase, stage:stages[s.approved.length], request:s.request, dialogue:s.dialogue,
    approved:s.approved, candidate:s.candidate, feedback:s.feedback};
}
function checkBuild(root,s) {
  const build = s.approved.find(x => x.stage === 'build') || (s.phase === 'review' && s.candidate?.stage === 'build' && s.candidate);
  if (build) need(buildHash(root) === build.buildHash,'Build changed: reopen build and review again');
}
export function session(root, cmd, arg, extra) {
  const dir = join(root,'.rd'), file = join(dir,'session.json');
  function save(event) {
    s.audit.push(event);
    mkdirSync(dir,{recursive:true}); writeFileSync(file+'.tmp', JSON.stringify(s,null,2)); renameSync(file+'.tmp',file);
    return {phase:s.phase,stage:stages[s.approved.length] || 'done', ...(s.phase === 'confirmation' ? {confirmVersion:digest(s.candidate)} : {})};
  }
  let s;
  if (cmd === 'init') {
    need(!existsSync(file) && text(arg),'Need a new directory/session and a nonempty request');
    s = {request:arg, dialogue:[], approved:[], candidate:null, feedback:null, phase:'discover', audit:[]};
    return save({event:'init'});
  }
  s = JSON.parse(readFileSync(file,'utf8'));
  const p = packet(s), stage = p.stage;
  if (cmd === 'status') return {...p, ...(s.phase === 'confirmation' ? {confirmVersion:digest(s.candidate)} : {})};
  if (cmd === 'authorize') {
    need(s.phase === 'produce' && arg === stage && extra === digest(p), 'No current dispatch for this author');
    need(digest(JSON.parse(readFileSync(join(dir,'packets',extra+'.json'),'utf8'))) === extra, 'Dispatch packet changed');
    checkBuild(root,s); return true;
  }
  if (cmd === 'next') {
    need(['discover','produce','review'].includes(s.phase),`No dispatch: ${s.phase}`);
    checkBuild(root,s);
    const token = digest(p), path = `.rd/packets/${token}.json`;
    mkdirSync(join(dir,'packets'),{recursive:true});
    writeFileSync(join(root,path),JSON.stringify(p,null,2));
    // Raw Pi workflows cannot read host state. The monitor's host gate checks it before any author launches.
    if (s.phase === 'produce') writeFileSync(join(dir,'check.mjs'), `import {session} from ${JSON.stringify(import.meta.url)};\nsession(process.cwd(),'authorize',...process.argv.slice(2));\n`);
    return {phase:s.phase,stage,packet:path,token};
  }
  if (cmd === 'answer') {
    need(['user','confirmation'].includes(s.phase) && text(arg),'Not awaiting a user answer or correction');
    s.dialogue.push({product:s.candidate.text,user:arg}); s.feedback=null; s.candidate=null; s.phase='discover';
    return save({event:'user-answer',answer:arg});
  }
  if (cmd === 'confirm') {
    need(s.phase === 'confirmation' && arg === digest(s.candidate),'Confirmation must match the displayed baseline version');
    s.phase='review'; return save({event:'user-confirmation',version:arg});
  }
  if (cmd === 'reopen') {
    const index = stages.indexOf(arg);
    need(index >= 0 && index <= s.approved.length && text(extra),'Can only reopen the current or an earlier stage with a reason');
    s.approved = s.approved.slice(0,index);
    s.feedback={reason:extra,from:stage || 'done',evidence:s.phase === 'blocked' ? s.candidate || s.feedback : null};
    s.candidate=null; s.phase=index ? 'produce' : 'discover';
    return save({event:'reopen',stage:arg,reason:extra});
  }
  need(cmd === 'apply', 'Unknown command');
  need(['discover','produce','review'].includes(s.phase) && arg?.token === digest(p),'Stale, mismatched or unsolicited receipt');
  checkBuild(root,s);
  const a = arg.author;
  if (s.phase === 'review') {
    const votes = arg.votes;
    need(Array.isArray(votes) && votes.length === seats.length && seats.every(role => votes.some(v => v.role === role)), 'Need all five seats');
    need(votes.every(v => text(v.run) && v.run !== s.candidate.run && ['APPROVE','REVISE'].includes(v.decision) && text(v.evidence)) && new Set(votes.map(v=>v.run)).size === seats.length, 'Invalid or non-independent ballot');
    if (votes.every(v => v.decision === 'APPROVE')) {
      s.approved.push(s.candidate); s.candidate=null; s.feedback=null;
      s.phase=s.approved.length === stages.length ? 'done' : 'produce';
    } else { s.feedback={rejected:s.candidate,votes}; s.candidate=null; s.phase=stage === 'baseline' ? 'discover' : 'produce'; }
  } else if (s.phase === 'discover') {
    need(text(a?.run) && text(a.text) && ['ASK_USER','BASELINE'].includes(a.kind),'Invalid interview result');
    s.candidate={...a,stage}; s.phase=a.kind === 'ASK_USER' ? 'user' : 'confirmation';
  } else {
    const m = arg.monitor;
    need(text(m?.run) && text(m.evidence) && ['APPROVE','REVISE'].includes(m.decision),'Missing scope checkpoint');
    if (m.decision === 'REVISE') { s.feedback=m; s.phase='blocked'; }
    else {
      need(text(a?.run) && a.run !== m.run && text(a.text) && ['READY','BLOCKED'].includes(a.kind),'Invalid author receipt');
      let ready = a.kind === 'READY';
      if (ready && stage === 'cases') need(Array.isArray(a.caseIds) && a.caseIds.length && a.caseIds.every(text) && new Set(a.caseIds).size === a.caseIds.length,'Need unique case IDs');
      if (ready && stage === 'e2e') {
        const ids = s.approved.find(x=>x.stage === 'cases').caseIds;
        need(Array.isArray(a.checks) && a.checks.length === ids.length && ids.every(id=>a.checks.some(c=>c.id===id)) && a.checks.every(c=>['PASS','FAIL','BLOCKED'].includes(c.status) && text(c.evidence)),'Missing or invalid E2E evidence');
        ready = a.checks.every(c=>c.status==='PASS');
      }
      s.candidate={...a,stage,...(ready && stage === 'build' ? {buildHash:buildHash(root)} : {})};
      s.phase=ready ? 'review' : 'blocked'; if (!ready) s.feedback=s.candidate;
    }
  }
  return save({event:'apply',stage,receipt:arg});
}

// The CLI accepts the host's finished status file, not a supervisor's transcription of votes.
export function applyStatus(root, status) {
  const w = status.workflow, value = w?.value;
  need(status.state === 'complete' && status.mode === 'workflow' && resolve(status.cwd) === resolve(root), 'Wrong or unfinished workflow');
  need(w?.scriptDigest === hash(readFileSync(new URL('./agents.js',import.meta.url))) && value?.token === w.args?.token, 'Wrong script or packet');
  const p = session(root,'status');
  need(p.phase === w.args.phase && p.stage === w.args.stage, 'Unexpected workflow operation');
  const packetPath = `.rd/packets/${value.token}.json`;
  need(value.token === digest(p) && w.args.packet === packetPath && digest(JSON.parse(readFileSync(join(root,packetPath),'utf8'))) === value.token, 'Stale or altered packet');
  const expected = p.phase === 'review' ? seats.map(role => [role,value.votes?.find(v=>v.role===role)?.run]) : p.phase === 'discover' ? [['interview',value.author?.run]] : [['scope-check',value.monitor?.run], ...(value.monitor?.decision === 'APPROVE' ? [['author',value.author?.run]] : [])];
  need(expected.every(([key,id]) => text(id) && status.steps.some(s => s.workflowKey === key && s.status === 'completed' && s.runId === id)), 'Missing completed child evidence');
  return session(root,'apply',value);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [cmd,raw,extra]=process.argv.slice(2);
    const arg=['init','answer','apply'].includes(cmd) ? readFileSync(raw==='-' ? 0 : raw,'utf8').replace(/^\uFEFF/,'') : raw;
    const out=cmd==='apply' ? applyStatus(process.cwd(),JSON.parse(arg)) : session(process.cwd(),cmd,arg,extra);
    console.log(JSON.stringify(out,null,2));
  } catch (e) { console.error(e.message); process.exitCode=1; }
}
