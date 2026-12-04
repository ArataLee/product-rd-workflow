// Test setup only: upstream receipts below are synthetic, NOT real review evidence.
// Only the E2E author and E2E review are under live test in this isolated fixture.
import { session } from '../flow.mjs';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('./e2e-fixture/',import.meta.url));
const act=(cmd,arg)=>session(root,cmd,arg);
const req='测试夹具：本地用户通过 node app/double.mjs <字符> 输入一个 ASCII 数字 0–9，输出其两倍及换行，退出码 0。输入 x 时 stderr 为 invalid digit 加换行、无 stdout、退出码 1。不约定其他输入，不需部署。';
act('init',req);
function send(data) { return act('apply',{token:act('next').token,...data}); }
function approve(stage) { send({votes:['product','engineering','qa','monitor','specialist'].map(role=>({role,run:`fixture-${stage}-${role}`,decision:'APPROVE',evidence:'仅为 E2E 隔离测试预置的上游票'}))}); }
const proposed=send({author:{run:'fixture-pm',kind:'BASELINE',text:req}});
act('confirm',proposed.confirmVersion); approve('baseline');
for (const [stage,description] of [
  ['prd','R1 单个十进制数字取双倍；R2 字母 x 给出指定错误。使用场景、范围及输出契约见基线。'],
  ['design','Node 命令行入口 app/double.mjs：用单字符正则检查 R1，然后 Number(n)*2 输出；R2 写 stderr，设置退出码 1。'],
  ['cases','C1/R1：从夹具目录逐一运行 node app/double.mjs <0至9>，stdout 分别是 0 至 18 的偶数加换行，stderr 为空，退出 0。C2/R2：运行 node app/double.mjs x，stdout 为空，stderr 为 invalid digit 加换行，退出 1。'],
  ['build','已预置 app/double.mjs。构建无需安装依赖，按测试设计从命令行启动。']]) {
  send({monitor:{run:`fixture-pre-${stage}`,decision:'APPROVE',evidence:'预置输入'},author:{run:`fixture-author-${stage}`,kind:'READY',text:description,...(stage==='cases'?{caseIds:['C1','C2']}:{})}}); approve(stage);
}
console.log(JSON.stringify(act('next'),null,2));
