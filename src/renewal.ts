import { createHash } from "node:crypto";
import { checksum,day,distinct,id,language,list,object,order } from "./fields.js";
import type { Ledger,Accepted,ReportView } from "./ledger.js";
import type { Intake } from "./input.js";
import type { Provenance } from "./declaration.js";
import { need } from "./wire.js";

export interface RenewalRequest {
  name:string;
  date:string;
  next:string;
  locale:string;
  booths:string[];
}

export function renewalRequest(raw:unknown):RenewalRequest{
  const row=object(raw,["name","date","next","locale","booths"]);
  const booths=distinct(list(row.booths,150,"booths").map(x=>id(x,"booth")),x=>x,"booths");
  need(booths.length,"booths",0,"需要选定至少一处展位");
  const date=day(row.date);
  const next=day(row.next);
  need(date<=next,"period",0,"续展办理日期不能晚于下一场日期");
  return {name:id(row.name,"name"),date,next,locale:language(row.locale),
    booths:booths.sort(order)};
}

export type RenewalStatus=
  "ready"|"not_yet"|"withdrawn"|"expired"|"language_missing"
  |"report_missing"|"report_partial"|"report_expired"|"report_late";

export interface RenewalRow {
  booth:string;
  source:string;
  lot:string;
  product:string;
  origin:string;
  grams:number;
  status:RenewalStatus;
  title:string|null;
  reports:ReportView[];
  basis:ReportView|null;
  proofs:Provenance[];
}

const lotKey=(row:{booth:string;source:string;lot:string})=>[row.booth,row.source,row.lot].join("/");

function coversNext(report:ReportView,next:string){
  return report.from<=next&&next<report.until;
}

function evaluate(ledger:Ledger,item:Accepted,find:RenewalRequest):RenewalRow{
  const sample=item.value;
  const base={booth:sample.booth,source:item.source,lot:sample.lot,product:sample.product,
    origin:sample.origin,grams:sample.grams};
  const reports=ledger.reportsFor(item.source,sample.booth,sample.lot);
  const empty:RenewalRow={...base,status:"report_missing",title:null,reports,basis:null,proofs:[]};
  if(item.when>find.date) return {...empty,status:"not_yet"};
  if(item.withdrawal&&item.withdrawal.when<=find.date) return {...empty,status:"withdrawn"};
  if(!ledger.scope.issued(item.source,sample.booth,sample.origin,find.next)) return {...empty,status:"expired"};
  const title=sample.labels.find(label=>label.locale===find.locale)?.name;
  if(!title) return {...empty,status:"language_missing"};
  if(!reports.length) return {...empty,title};
  const complete=reports.filter(report=>report.received!==null&&report.digest!==null);
  const valid=complete.filter(report=>coversNext(report,find.next));
  const inTime=valid.filter(report=>report.received!<=find.date);
  if(inTime.length){
    const basis=inTime.sort((a,b)=>order(a.received!,b.received!)||order(a.report,b.report))[0];
    return {...base,status:"ready",title,reports,basis,proofs:basis.pieces.map(piece=>piece.proof)};
  }
  let status:RenewalStatus;
  if(valid.length) status="report_late";
  else if(reports.some(report=>report.received===null)) status="report_partial";
  else status="report_expired";
  return {...base,status,title,reports,basis:null,proofs:[]};
}

export function renewalReview(ledger:Ledger,find:RenewalRequest){
  const booths=new Set(find.booths);
  const rows=ledger.items().filter(item=>booths.has(item.value.booth))
    .map(item=>evaluate(ledger,item,find));
  rows.sort((a,b)=>order(a.booth,b.booth)||order(a.source,b.source)||order(a.lot,b.lot));
  const passing=rows.filter(row=>row.status==="ready");
  const group=passing.reduce((index,row)=>index.set(row.booth,(index.get(row.booth)??0)+row.grams),new Map<string,number>());
  return {find,
    booths:find.booths.map(id=>({id,displayed:group.get(id)??0})),
    passing,hold:rows.filter(row=>row.status!=="ready")};
}

export function sealRenewal(report:Intake,find:RenewalRequest){
  need(!report.failure,"unsealed",0,"只有完整声明才能办理续展");
  const check=renewalReview(report.ledger,find);
  const vouchers=check.passing.map(row=>({source:row.source,booth:row.booth,lot:row.lot,
    title:row.title,origin:row.origin,grams:row.grams,
    report:row.basis!.report,sampled:row.basis!.sampled,received:row.basis!.received,
    from:row.basis!.from,until:row.basis!.until,digest:row.basis!.digest,
    proofs:row.proofs}));
  const proof={schema:1,find,input:{digest:report.digest,len:report.length},
    scope:report.ledger.scope.digest,vouchers,held:check.hold.length};
  const seal=createHash("sha256").update(JSON.stringify(proof)).digest("hex");
  return {...proof,seal};
}

export function verifyRenewal(report:Intake,value:unknown){
  const data=object(value,["schema","find","input","scope","vouchers","held","seal"]);
  const from=object(data.input,["digest","len"]);
  need(data.schema===1,"renewal_version",0,"续展回执格式不符");
  need(checksum(from.digest)===report.digest&&
    Number.isSafeInteger(from.len)&&from.len===report.length,"renewal_input",0,"续展凭证来自另一份原件");
  need(checksum(data.scope)===report.ledger.scope.digest,"renewal_scope",0,"许可登记已变化");
  const generated=sealRenewal(report,renewalRequest(data.find));
  need(JSON.stringify(generated)===JSON.stringify(data),"renewal_proof",0,"历史续展凭证与复算不一致");
  return {valid:true,seal:generated.seal,items:generated.vouchers.length,held:generated.held};
}

function sessionSnapshot(ledger:Ledger,find:RenewalRequest){
  const check=renewalReview(ledger,find);
  const index=new Map([...check.passing,...check.hold].map(row=>[lotKey(row),row]));
  return {find,index};
}

export function renewalTrace(ledger:Ledger,raw:unknown){
  const row=object(raw,["sessions"]);
  const sessions=distinct(list(row.sessions,2,"sessions").map(renewalRequest),
    item=>item.name,"sessions");
  need(sessions.length>=2,"sessions",0,"续展回查需要至少两场办理");
  const snapshots=sessions.map(find=>sessionSnapshot(ledger,find));
  const keys=new Set(snapshots.flatMap(snapshot=>[...snapshot.index.keys()]));
  const lots=[...keys].sort(order).map(key=>({key,
    sessions:snapshots.map(snapshot=>{
      const row=snapshot.index.get(key);
      return {name:snapshot.find.name,date:snapshot.find.date,next:snapshot.find.next,
        status:row?.status??null,
        basis:row?.basis?{report:row.basis.report,sampled:row.basis.sampled,
          received:row.basis.received,from:row.basis.from,until:row.basis.until,
          digest:row.basis.digest}:null,
        reports:(row?.reports??[]).map(report=>({report:report.report,sampled:report.sampled,
          received:report.received,from:report.from,until:report.until,digest:report.digest,
          parts:report.pieces.length,total:report.pieces[0]?.parts??0}))};
    })}));
  return {sessions:sessions.map(item=>({name:item.name,date:item.date,next:item.next})),lots};
}
