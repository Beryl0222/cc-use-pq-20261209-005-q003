import assert from "node:assert/strict";
import test from "node:test";
import type { Intake } from "../src/input.js";
import type { Ledger } from "../src/ledger.js";
import { IntakeError } from "../src/wire.js";
import {
  renewalRequest,renewalReview,sealRenewal,verifyRenewal,renewalTrace,
} from "../src/renewal.js";
import { intake } from "../src/input.js";
import { locate,original } from "../src/evidence.js";
import { ledger,sample,wire,start,end,temporary,put } from "./support.js";
import type { ReportPiece } from "../src/declaration.js";

const piece=(overrides:Partial<ReportPiece>={}):ReportPiece=>({type:"report",report:"R1",
  booth:"Main",lot:"G1",sampled:"2026-12-08",from:"2026-12-05",until:"2026-12-20",
  part:1,parts:2,piece:"首段文字",...overrides});

const boardBatch=(version:number,at:string,records:unknown[],batch="B"+version)=>
  [start(batch,"Board",at,version),...records,end(batch,records.length)];
const guestBatch=(version:number,at:string,records:unknown[],batch="G"+version)=>
  [start(batch,"Guest",at,version),...records,end(batch,records.length)];

const find={name:"Second",date:"2026-12-12",next:"2026-12-16",locale:"zh",booths:["Main","Guest"]};
const asIntake=(state:Ledger,digest="a".repeat(64)):Intake=>
  ({ledger:state,failure:null,read:1,length:1,digest});

test("续展区分待补片段、可办结与已撤样，检测时间和接受时间分别记录",async()=>{
  const {scope,entries}=await sample();
  const state=ledger(scope,wire([
    ...entries,
    ...guestBatch(2,"2026-12-11",[piece({report:"RG2",booth:"Guest",lot:"G2",part:1,parts:2,piece:"片段一"})]),
    ...boardBatch(4,"2026-12-11",[
      piece({part:1,piece:"片段一"}),piece({part:2,piece:"片段二"}),
    ]),
  ]));
  const check=renewalReview(state,renewalRequest(find));
  assert.deepEqual(check.passing.map(row=>row.lot),["G1"]);
  assert.deepEqual(check.hold.map(row=>[row.lot,row.status]),
    [["G2","report_partial"],["T1","withdrawn"]]);
  const g1=check.passing[0];
  assert.equal(g1.basis?.sampled,"2026-12-08");
  assert.equal(g1.basis?.received,"2026-12-11");
  assert.equal(g1.proofs.length,2);
  const g2=check.hold.find(row=>row.lot==="G2")!;
  assert.equal(g2.reports[0].received,null);
  const voucher=sealRenewal(asIntake(state),renewalRequest(find));
  assert.equal(voucher.vouchers.length,1);
  assert.equal(voucher.held,2);
  assert.equal(verifyRenewal(asIntake(state),voucher).items,1);
  assert.throws(()=>verifyRenewal(asIntake(state),{...voucher,seal:"0".repeat(64)}),/与复算不一致/);
});

test("只剩最后一段出处的半条报告不能把待办变成通过，补齐后接受时间取最后收件批次",async()=>{
  const {scope,entries}=await sample();
  const half=ledger(scope,wire([
    ...entries,
    ...boardBatch(4,"2026-12-11",[piece({report:"RLast",part:2,parts:2,piece:"只有末段"})]),
  ]));
  const pending=renewalReview(half,renewalRequest(find));
  assert.equal(pending.passing.length,0);
  assert.equal(pending.hold.find(row=>row.lot==="G1")?.status,"report_partial");
  const whole=ledger(scope,wire([
    ...entries,
    ...boardBatch(4,"2026-12-11",[piece({report:"RLast",part:2,parts:2,piece:"只有末段"})]),
    ...boardBatch(5,"2026-12-15",[piece({report:"RLast",part:1,parts:2,piece:"补上首段"})]),
  ]));
  const report=whole.reportsFor("Board","Main","G1")[0];
  assert.equal(report.received,"2026-12-15");
  const later=renewalReview(whole,renewalRequest({...find,date:"2026-12-15"}));
  assert.deepEqual(later.passing.map(row=>row.lot),["G1"]);
});

test("报告在续展办结后才收齐时不能更换已发凭证，但可供下一次办理",async()=>{
  const {scope,entries}=await sample();
  const before=ledger(scope,wire([
    ...entries,
    ...boardBatch(4,"2026-12-11",[
      piece({part:1,piece:"片段一"}),piece({part:2,piece:"片段二"}),
    ]),
    ...guestBatch(2,"2026-12-11",[piece({report:"RG2",booth:"Guest",lot:"G2",part:1,parts:2})]),
  ]));
  const first=sealRenewal(asIntake(before,"a".repeat(64)),renewalRequest(find));
  assert.equal(first.vouchers.length,1);
  assert.equal(verifyRenewal(asIntake(before,"a".repeat(64)),first).valid,true);
  const after=ledger(scope,wire([
    ...entries,
    ...boardBatch(4,"2026-12-11",[
      piece({part:1,piece:"片段一"}),piece({part:2,piece:"片段二"}),
    ]),
    ...guestBatch(2,"2026-12-11",[piece({report:"RG2",booth:"Guest",lot:"G2",part:1,parts:2})]),
    ...guestBatch(3,"2026-12-14",[piece({report:"RG2",booth:"Guest",lot:"G2",part:2,parts:2,piece:"后到片段"})]),
  ]));
  assert.throws(()=>verifyRenewal(asIntake(after,"b".repeat(64)),first),/另一份原件/);
  const next=renewalReview(after,renewalRequest({...find,name:"Third",date:"2026-12-15"}));
  assert.deepEqual(next.passing.map(row=>row.lot),["G2","G1"]);
  const g2=next.passing.find(row=>row.lot==="G2")!;
  assert.equal(g2.basis?.received,"2026-12-14");
  const second=sealRenewal(asIntake(after,"b".repeat(64)),renewalRequest({...find,name:"Third",date:"2026-12-15"}));
  assert.equal(second.vouchers.length,2);
  assert.equal(verifyRenewal(asIntake(after,"b".repeat(64)),second).items,2);
});

test("检测依据按对下一场是否有效区分过期与晚到，晚到不冒充在场证据",async()=>{
  const {scope,entries}=await sample();
  const expired=ledger(scope,wire([
    ...entries,
    ...boardBatch(4,"2026-12-11",[
      piece({report:"ROld",from:"2026-12-01",until:"2026-12-14",part:1,parts:1,piece:"旧依据"}),
    ]),
  ]));
  assert.equal(renewalReview(expired,renewalRequest(find)).hold.find(row=>row.lot==="G1")?.status,
    "report_expired");
  const late=ledger(scope,wire([
    ...entries,
    ...boardBatch(4,"2026-12-11",[
      piece({report:"ROld",from:"2026-12-01",until:"2026-12-14",part:1,parts:1,piece:"旧依据"}),
    ]),
    ...guestBatch(2,"2026-12-14",[
      piece({booth:"Guest",lot:"G2",report:"RLate",part:1,parts:1,piece:"新依据"}),
    ]),
  ]));
  const row=renewalReview(late,renewalRequest(find)).hold.find(item=>item.lot==="G1")!;
  assert.equal(row.status,"report_expired");
  assert.equal(row.reports.length,1);
  assert.equal(row.basis,null);
  const g2=renewalReview(late,renewalRequest(find)).hold.find(item=>item.lot==="G2")!;
  assert.equal(g2.status,"report_late");
  assert.equal(g2.reports[0].received,"2026-12-14");
});

test("同一份报告按不同位置截开接齐，续展决定与原始位置回查保持一致",async()=>{
  const {scope,entries}=await sample();
  const two=ledger(scope,wire([
    ...entries,
    ...boardBatch(4,"2026-12-11",[
      piece({part:1,parts:2,piece:"abc"}),piece({part:2,parts:2,piece:"def"}),
    ]),
  ]));
  const three=ledger(scope,wire([
    ...entries,
    ...boardBatch(4,"2026-12-11",[
      piece({part:1,parts:3,piece:"ab"}),piece({part:2,parts:3,piece:"cd"}),
      piece({part:3,parts:3,piece:"ef"}),
    ]),
  ]),7);
  for(const state of [two,three]){
    const check=renewalReview(state,renewalRequest(find));
    const g1=check.passing.find(row=>row.lot==="G1");
    assert.ok(g1);
    assert.equal(g1!.basis?.report,"R1");
    assert.equal(g1!.basis?.sampled,"2026-12-08");
    assert.equal(g1!.basis?.received,"2026-12-11");
    assert.equal(g1!.basis?.from,"2026-12-05");
    assert.equal(g1!.basis?.until,"2026-12-20");
  }
  assert.notEqual(two.reportsFor("Board","Main","G1")[0].digest,three.reportsFor("Board","Main","G1")[0].digest);
  await temporary(async dir=>{
    const bytes=wire([
      ...entries,
      ...boardBatch(4,"2026-12-11",[
        piece({part:1,parts:3,piece:"ab"}),piece({part:2,parts:3,piece:"cd"}),
        piece({part:3,parts:3,piece:"ef"}),
      ]),
    ]);
    const path=await put(dir,"flow",bytes);
    const report=await intake(path,scope,1,false);
    const basis=renewalReview(report.ledger,renewalRequest(find)).passing.find(row=>row.lot==="G1")!;
    const documents=await original(path,report,basis.proofs);
    assert.deepEqual(documents.map(row=>JSON.parse(row.text).piece),["ab","cd","ef"]);
    const body=basis.proofs[1].body;
    const located=locate(report,body);
    assert.equal(located[0].batch,"B4");
    assert.equal(located[0].matches[0].hash,basis.proofs[1].hash);
    assert.equal(verifyRenewal(report,sealRenewal(report,renewalRequest(find))).items,1);
  });
});

test("报告片段冲突、重复序号、未知批号和越界有效期分别拒绝",async()=>{
  const {scope,entries}=await sample();
  const reject=(rows:unknown[],code:string)=>
    assert.throws(()=>ledger(scope,wire(rows)),(error:unknown)=>
      error instanceof IntakeError&&error.code===code);
  reject([...entries,...boardBatch(4,"2026-12-11",[
    piece({part:1}),piece({part:2,sampled:"2026-12-09"}),
  ])],"report_conflict");
  reject([...entries,...boardBatch(4,"2026-12-11",[
    piece({part:1,parts:1}),piece({part:1,parts:1,piece:"重复"}),
  ])],"report_part");
  reject([...entries,...boardBatch(4,"2026-12-11",[piece({lot:"Missing"})])],"report_lot");
  reject([...entries,...guestBatch(2,"2026-12-11",[piece({booth:"Guest",lot:"Missing",report:"X"})])],"report_lot");
  reject([...entries,...boardBatch(4,"2026-12-11",[piece({from:"2026-12-20",until:"2026-12-19"})])],"period");
  reject([...entries,...boardBatch(4,"2026-12-11",[
    piece({report:"RT",lot:"T1",part:1,parts:1,piece:"撤样后的依据"}),
  ])],"report_lot");
});

test("两场回查同时给出各自依据，并区分检测发生时间与本台接受时间",async()=>{
  const {scope,entries}=await sample();
  const state=ledger(scope,wire([
    ...entries,
    ...boardBatch(4,"2026-12-11",[
      piece({part:1,piece:"片段一"}),piece({part:2,piece:"片段二"}),
    ]),
    ...guestBatch(2,"2026-12-11",[
      piece({report:"RG2",booth:"Guest",lot:"G2",part:1,parts:2,piece:"一"}),
      piece({report:"RG2",booth:"Guest",lot:"G2",part:2,parts:2,piece:"二"}),
    ]),
  ]));
  const trace=renewalTrace(state,{sessions:[
    {...find,name:"First",date:"2026-12-09",next:"2026-12-12"},
    {...find,name:"Second",date:"2026-12-12",next:"2026-12-16"},
  ]});
  const g1=trace.lots.find(row=>row.key==="Main/Board/G1")!;
  assert.deepEqual(g1.sessions.map(row=>row.status),["report_late","ready"]);
  assert.equal(g1.sessions[0].basis,null);
  assert.deepEqual(g1.sessions[1].basis && [g1.sessions[1].basis.sampled,g1.sessions[1].basis.received],
    ["2026-12-08","2026-12-11"]);
  const t1=trace.lots.find(row=>row.key==="Main/Board/T1")!;
  assert.deepEqual(t1.sessions.map(row=>row.status),["expired","withdrawn"]);
  assert.throws(()=>renewalRequest({...find,date:"2026-12-17"}),/不能晚于下一场/);
  assert.throws(()=>renewalTrace(state,{sessions:[{...find,name:"Only"}]}),/至少两场/);
});

test("准用在下一场失效或缺少语种称谓时，报告再齐全也不能办结",async()=>{
  const {scope,entries}=await sample();
  const state=ledger(scope,wire([
    ...entries,
    ...boardBatch(4,"2026-12-11",[piece({part:1,parts:1,piece:"依据"})]),
    ...guestBatch(2,"2026-12-11",[
      piece({report:"RG2",booth:"Guest",lot:"G2",part:1,parts:1,piece:"依据"}),
    ]),
  ]));
  const permitEnd=renewalReview(state,renewalRequest({...find,date:"2026-12-20",next:"2026-12-31"}));
  assert.equal(permitEnd.hold.find(row=>row.lot==="G1")?.status,"expired");
  const english=renewalReview(state,renewalRequest({...find,locale:"en"}));
  assert.equal(english.hold.find(row=>row.lot==="G2")?.status,"language_missing");
  const summary=renewalReview(state,renewalRequest(find));
  assert.deepEqual(summary.booths,[{id:"Guest",displayed:1250},{id:"Main",displayed:2500}]);
});
