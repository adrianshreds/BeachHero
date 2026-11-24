import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createHash } from "node:crypto";
import ts from "typescript";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

function harness({ rows = [], authorized = true, user = true, rpcError = null, queryError = false, pageCap = 200, media = null, publicAllowed = false, auditFailure = false, audits = [], mediaError = false, rpcThrows = false, hiddenState = "secured", secureResult = { ok: true, moved: true } } = {}) {
  const calls = [];
  function query(table) {
    let cursor = "", size = 200; const filters = [], memberships = [], orders = [];
    const q = {
      select(columns) { calls.push(["select", table, columns]); return q; },
      order(key, options) { orders.push([key,options.ascending]); return q; }, limit(n) { size = n; return q; },
      gt(key, value) { assert.equal(key, "id"); cursor = value; return q; },
      eq(key, value) { filters.push([key, value]); return q; },
      in(key, values) { memberships.push([key,Array.from(values)]); calls.push(["in",table,key,Array.from(values)]); return q; },
      async maybeSingle() {
        const source=table==="media_assets"?(media?[media]:[]):rows;
        return { data: source.find(row => filters.every(([k,v]) => row[k] === v)) ?? null, error: table==="media_assets" && mediaError ? {message:"media query failed"} : null };
      },
      then(resolve, reject) {
        const source = table === "moderation_reports" ? rows : table === "moderation_actions" ? audits : [];
        const data = source.filter(r => r.id > cursor && filters.every(([k,v]) => r[k] === v) && memberships.every(([k,vs])=>vs.includes(r[k])))
          .sort((a,b) => { for(const [key,asc] of orders){ if(a[key]!==b[key]) return (a[key]<b[key]?-1:1)*(asc?1:-1); } return 0; })
          .slice(0,Math.min(size,pageCap));
        return Promise.resolve({ data, error: queryError || (auditFailure && table==="moderation_actions") ? { message: "failure" } : null }).then(resolve,reject);
      },
    }; return q;
  }
  const client = { from(table) { calls.push(["from",table]); return query(table); },
    auth: { getUser: async () => ({ data: { user: user ? { id: "user" } : null } }) },
    rpc: async (name,args) => {
      calls.push(["rpc",name,args]); if(rpcThrows&&name!=="moderation_report_detail_page")throw Error("transport failed");
      if(name === "moderation_report_groups") {
        // Contract stub only; actual SQL behavior is covered by parent-run pgTAP.
        // Mirrors SQL order (md5(target_table), target_id, target_table C bytes).
        const sortKey=r=>[createHash("md5").update(r.target_table).digest("hex"),r.target_id,Buffer.from(r.target_table).toString("hex")];
        const cmp=(a,b)=>{for(let i=0;i<3;i++){if(a[i]!==b[i])return a[i]<b[i]?-1:1;}return 0;};
        const groups = new Map();
        for(const r of [...rows].sort((a,b)=>a.id.localeCompare(b.id))) {
          const key=JSON.stringify([r.target_table,r.target_id]);
          const g=groups.get(key)??{sort:sortKey(r),target_table:r.target_table,target_id:r.target_id,report_id:r.id,report_count:0,active_count:0,all:[]};
          g.report_count++;if(["open","in_review"].includes(r.status))g.active_count++;
          if(!g.all.includes(r.reason))g.all.push(r.reason);groups.set(key,g);
        }
        let after=null;
        if(args.p_after_report_id!==null){
          const anchor=rows.find(r=>r.id===args.p_after_report_id);
          if(!anchor) return {data:null,error:{code:"22023",message:"cursor report not found"}};
          after=sortKey(anchor);
        }
        const cut=t=>[...t].slice(0,200).join("");
        return {data:[...groups.values()].sort((a,b)=>cmp(a.sort,b.sort)).filter(g=>!after||cmp(g.sort,after)>0).slice(0,21).map(({all,sort,...g})=>({...g,
          target_table:cut(g.target_table),target_table_truncated:[...g.target_table].length>200,
          distinct_reason_count:all.length,reasons:all.slice(0,10).map(t=>({reason:cut(t),truncated:[...t].length>200}))})),
          error:rpcError||(queryError?{message:"failure"}:null)};
      }
      if(name === "moderation_report_detail_page") {
        // Lane 2 contract stub only; SQL behavior is covered by the parent-run
        // fixture supabase/tests/report_detail_anchor_page.sql. Exact target match.
        const anchor=rows.find(r=>r.id===args.p_report_id);
        if(queryError) return {data:null,error:{message:"failure"}};
        if(!anchor) return {data:null,error:{code:"22023",message:"report not found"}};
        const same=rows.filter(r=>r.target_table===anchor.target_table&&r.target_id===anchor.target_id).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
        return {data:{total_reports:same.length,reports:same.filter(r=>args.p_after_report_id===null||r.id>args.p_after_report_id).slice(0,21)
          .map(r=>({id:r.id,reason:r.reason,details:r.details,status:r.status,created_at:r.created_at,updated_at:r.updated_at}))},error:null};
      }
      return { data: name==="public_media_eligible"?publicAllowed:false, error: rpcError };
    },
  };
  function load(file) {
    const exports = {};
    const code = ts.transpileModule(readFileSync(new URL("../src/"+file,import.meta.url),"utf8"),{ compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true} }).outputText;
    vm.runInNewContext(code,{exports,require(name) {
      if(name==="server-only") return {};
      if(name==="@/lib/auth/guards") return {requireRolesOrRedirect: async (roles,options) => { assert.deepEqual(Array.from(roles),["moderator"]); calls.push(["guard",options?.nextPath]); if(!authorized) throw Error("denied"); }};
      if(name==="react/jsx-runtime") return jsxRuntime;
      if(name==="next/link") return {__esModule:true,default:"a"};
      if(name==="@/lib/media/report-queue") return load("lib/media/report-queue.ts");
      if(name==="@/components/state-panel") return load("components/state-panel.tsx");
      if(name==="@/components/page-header") return load("components/page-header.tsx");
      // Unrelated interactive form behavior remains covered by its existing suite.
      if(name==="@/components/mod/report-triage-form") return {ReportTriageForm:()=>null};
      // TES-3: the hide form's own behavior is the hideReportedMediaAction tests below.
      if(name==="@/components/mod/hide-media-form") return {HideMediaForm:p=>jsxRuntime.jsx("hide-media-form",{"data-media":p.mediaId,"data-report":p.reportId??"none"})};
      if(name==="@/components/mod/secure-hidden-media-form") return {SecureHiddenMediaForm:p=>jsxRuntime.jsx("secure-hidden-media-form",{"data-media":p.mediaId,"data-state":p.storageState})};
      // TES-3: real Storage moves are covered by the live simple-mvp suite.
      if(name==="@/lib/media/hidden-media-storage") return {
        hiddenMediaStorageState:async id=>{calls.push(["storage-state",id]);return hiddenState;},
        secureHiddenMediaStorage:async id=>{calls.push(["secure",id]);return secureResult;},
      };
      if(name==="@/lib/supabase/server") return {createClient: async () => {calls.push(["client"]); return client;}};
      if(name==="next/cache") return {revalidatePath:p=>calls.push(["refresh",p])};
      throw Error("Unexpected dependency "+name);
    }});
    return exports;
  }
  return { calls, load };
}
// Lane 2 c1: report IDs are complete UUIDs, as moderation_reports.id is uuid.
const R = n => "00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const row = (n,target="media-a",table="media_assets") => ({id:R(n),target_table:table,target_id:target,reason:"privacy",details:null,status:"open",created_at:"2026-11-13T00:00:00Z",updated_at:"2026-11-13T00:00:00Z"});
async function renderDetail(h,id=R(1),after="") {
  return renderToStaticMarkup(await h.load("app/mod/reports/[id]/page.tsx").default({
    params:Promise.resolve({id}),searchParams:Promise.resolve({after}),
  }));
}
for(const [name,options,expected] of [
  ["positive",{publicAllowed:true},"public"],
  ["negative",{publicAllowed:false},"not_public"],
  ["RPC error",{rpcError:{message:"internal failure"}},"check_failed"],
  ["transport exception",{rpcThrows:true},"check_failed"],
  ["unexpected null",{publicAllowed:null},"check_failed"],
]) test("actual loader and rendered preview copy: "+name,async()=>{
  const h=harness({rows:[row(1)],media:{id:"media-a",media_type:"video"},...options});
  const result=await h.load("lib/media/report-queue.ts").loadReportDetail(R(1));
  assert.equal(result.previewState,expected);
  const html=await renderDetail(h);
  if(expected==="public"){
    assert.match(html,/<video[^>]*src="\/api\/media\/media-a\/content"/);
    assert.doesNotMatch(html,/not currently public|Could not check whether/);
  }else{
    assert.doesNotMatch(html,/<video|<img|src=.*\/content/);
    if(expected==="not_public") assert.match(html,/this item is not currently public/);
    else {
      assert.match(html,/Could not check whether this media is public/);
      assert.match(html,/Refresh this report to retry/);
      assert.doesNotMatch(html,/this item is not currently public|internal failure/);
    }
  }
});
test("validated detail login return path; malformed IDs fall back to queue",async()=>{
  const valid="11111111-1111-4111-8111-111111111111";
  for(const id of [valid,"//evil.example","../reports?next=evil",valid+"?x=1",valid+"\n","not-a-uuid"]){
    const h=harness({authorized:false});
    await assert.rejects(()=>h.load("lib/media/report-queue.ts").loadReportDetail(id),/denied/);
    assert.equal(h.calls[0][1],id===valid?"/mod/reports/"+valid:"/mod/reports");
    assert.equal(h.calls.some(c=>c[0]==="client"),false);
  }
});
const audit=(n,target=R(1),table="moderation_reports")=>({
  id:String(n).padStart(6,"0"),target_id:target,target_table:table,
  action_type:"report_triage",notes:"private-note-"+n,moderator_id:"mod",
  created_at:"2026-11-13T00:00:00Z",
});
test("positive audit filters target table and displayed report IDs before ordering/limit",async()=>{
  const rows=Array.from({length:21},(_,i)=>row(i+1));
  const h=harness({rows,audits:[audit(1),audit(2,R(20)),audit(3,R(21)),audit(4,"foreign"),audit(5,R(1),"media_assets")]});
  const api=h.load("lib/media/report-queue.ts");
  const first=await api.loadReportDetail(R(1));
  assert.deepEqual(Array.from(first.actions,a=>a.id),["000002","000001"]);
  assert.equal(first.auditTruncated,false);
  const second=await api.loadReportDetail(R(1),first.nextCursor);
  assert.deepEqual(Array.from(second.actions,a=>a.id),["000003"]);
  const html=await renderDetail(h);assert.match(html,/private-note-1/);assert.match(html,/private-note-2/);
  assert.doesNotMatch(html,/private-note-[345]/);
  assert.equal(h.calls.find(c=>c[0]==="in")[3].length,20);
});
test("101 audit sentinel displays only latest 100 and truthful truncation",async()=>{
  const h=harness({rows:[row(1)],audits:Array.from({length:101},(_,i)=>audit(i+1))});
  const result=await h.load("lib/media/report-queue.ts").loadReportDetail(R(1));
  assert.equal(result.actions.length,100);assert.equal(result.actions[0].id,"000101");
  assert.equal(result.actions[99].id,"000002");assert.equal(result.auditTruncated,true);
  const html=await renderDetail(h);assert.match(html,/Showing the latest 100 audit entries/);
  assert.doesNotMatch(html,/private-note-1<\/p>/);
});
test("exactly 100 audit entries are not labelled truncated",async()=>{
  const h=harness({rows:[row(1)],audits:Array.from({length:100},(_,i)=>audit(i+1))});
  const result=await h.load("lib/media/report-queue.ts").loadReportDetail(R(1));
  assert.equal(result.actions.length,100);assert.equal(result.auditTruncated,false);
});
test("media query error withholds metadata and never checks or renders footage",async()=>{
  const h=harness({rows:[row(1)],media:{id:"media-a",media_type:"video"},mediaError:true,publicAllowed:true});
  const result=await h.load("lib/media/report-queue.ts").loadReportDetail(R(1));
  assert.equal(result.media,null);assert.equal(result.previewState,"check_failed");
  assert.equal(h.calls.some(c=>c[0]==="rpc"&&c[1]!=="moderation_report_detail_page"),false);
  const html=await renderDetail(h);
  assert.match(html,/Upload details unavailable/);assert.doesNotMatch(html,/<video|<img|this item is not currently public/);
});
const queueTarget = value => "00000000-0000-0000-0000-" + String(value.startsWith("other-") ? 100 + Number(value.slice(6)) : value === "same" ? 2 : 1).padStart(12,"0");
const queueRow = (n,target="media-a",table="media_assets") => ({...row(n,target,table),id:"10000000-0000-0000-0000-"+String(n).padStart(12,"0"),target_id:queueTarget(target)});
test("group before pagination: a target spanning fetch pages appears once with its full count",async()=>{
  const rows=Array.from({length:450},(_,i)=>queueRow(i+1));
  for(let i=0;i<25;i++) rows.push(queueRow(451+i,"other-"+String(i).padStart(2,"0")));
  const h=harness({rows});const api=h.load("lib/media/report-queue.ts");
  const first=await api.loadReportQueue();assert.equal(first.ok,true);assert.equal(first.groups.length,20);
  assert.equal(first.groups.find(g=>g.targetId===queueTarget("media-a")).count,450);
  const second=await api.loadReportQueue(first.nextCursor);assert.equal(second.ok,true);
  const keys=[...first.groups,...second.groups].map(g=>g.key);assert.equal(new Set(keys).size,26);assert.equal(keys.length,26);
});
test("group key includes target table",async()=>{
  const h=harness({rows:[queueRow(1,"same"),queueRow(2,"same","profiles")]});
  const result=await h.load("lib/media/report-queue.ts").loadReportQueue();assert.equal(result.groups.length,2);
});
test("short backend pages are not mistaken for end of report set",async()=>{
  const h=harness({rows:Array.from({length:31},(_,i)=>queueRow(i+1)),pageCap:7});
  const result=await h.load("lib/media/report-queue.ts").loadReportQueue();
  assert.equal(result.ok,true);assert.equal(result.groups[0].count,31);
});
test("group RPC no longer rejects a target above the former 10000-report ceiling",async()=>{
  const h=harness({rows:Array.from({length:10001},(_,i)=>queueRow(i+1))});
  const result=await h.load("lib/media/report-queue.ts").loadReportQueue();assert.equal(result.ok,true);assert.equal(result.groups[0].count,10001);
});
test("hostile stored targets page via report cursor: exact totals, no skip, no duplicate",async()=>{
  const hostile=["!","médias 🌊","","x".repeat(5000),"x".repeat(5000)+"y","a\"b\\c\n<script>","media_assets","profiles"];
  const rows=[];let n=0;
  for(const [i,table] of hostile.entries()) for(let t=0;t<4;t++){
    // Same target, several reports with identical timestamps; plus same UUID across tables.
    const reports=t===0?7:1;
    for(let k=0;k<reports;k++) rows.push({...queueRow(++n),target_table:table,target_id:"00000000-0000-0000-0000-"+String(t+1).padStart(12,"0"),
      status:k%2?"resolved":"open",reason:"reason-"+(k%3)});
  }
  const h=harness({rows});const api=h.load("lib/media/report-queue.ts");
  let cursor="",pages=0;const seen=[];
  do { const r=await api.loadReportQueue(cursor);assert.equal(r.ok,true);assert.ok(r.groups.length<=20);seen.push(...r.groups);cursor=r.nextCursor;pages++; } while(cursor);
  assert.equal(pages,2);assert.equal(seen.length,hostile.length*4);
  assert.equal(new Set(seen.map(g=>g.key)).size,seen.length);
  assert.equal(seen.reduce((s,g)=>s+g.count,0),rows.length);
  const prolific=seen.filter(g=>g.count===7);assert.equal(prolific.length,hostile.length);
  for(const g of prolific){assert.equal(g.activeCount,4);assert.equal(g.distinctReasonCount,3);}
  for(const g of seen) assert.ok([...g.targetTable].length<=201);
  const longs=seen.filter(g=>g.targetTableTruncated);assert.equal(longs.length,8);
  assert.ok(longs.every(g=>g.targetTable==="x".repeat(200)+"…"));
  assert.ok(seen.some(g=>g.targetTable==="!")&&seen.some(g=>g.targetTable==="médias 🌊")&&seen.some(g=>g.targetTable===""));
  for(const c of h.calls.filter(c=>c[0]==="rpc")) assert.deepEqual(Object.keys(c[2]),["p_after_report_id"]);
  const html=renderToStaticMarkup(await h.load("app/mod/reports/page.tsx").default({searchParams:Promise.resolve({})}));
  assert.doesNotMatch(html,/<script>/);
});
test("unknown or legacy cursor fails closed instead of restarting or skipping",async()=>{
  const h=harness({rows:[queueRow(1)]});const api=h.load("lib/media/report-queue.ts");
  assert.equal((await api.loadReportQueue("99999999-0000-0000-0000-000000000000")).ok,false);
  assert.equal((await api.loadReportQueue(JSON.stringify(["media_assets",queueTarget("media-a")]))).ok,false);
});
test("rendered queue shows capped reasons truthfully while counts cover every report",async()=>{
  const rows=Array.from({length:30},(_,i)=>({...queueRow(i+1),reason:i===0?"long-"+"q".repeat(400):"reason-"+String(i).padStart(2,"0")}));
  const h=harness({rows});const result=await h.load("lib/media/report-queue.ts").loadReportQueue();
  const g=result.groups[0];assert.equal(g.count,30);assert.equal(g.distinctReasonCount,30);assert.equal(g.reasonsTruncated,true);
  assert.equal(g.reasons.length,11);assert.equal(g.reasons[0],"long-"+"q".repeat(195)+"…");assert.equal(g.reasons[10],"20 more reasons not shown");
  const html=renderToStaticMarkup(await h.load("app/mod/reports/page.tsx").default({searchParams:Promise.resolve({})}));
  assert.match(html,/20 more reasons not shown/);assert.doesNotMatch(html,/q{201}|reason-10/);
});
test("detail pages contain only sibling reports; pagination loses no report and omits reporter identity",async()=>{
  const rows=Array.from({length:45},(_,i)=>row(i+1));
  rows.push(row(90,"foreign"));
  const h=harness({rows});const api=h.load("lib/media/report-queue.ts");let cursor="",ids=[];
  do {
    const result=await api.loadReportDetail(R(1),cursor);
    assert.equal(result.ok,true);assert.equal(result.totalReports,45);
    ids.push(...result.reports.map(r=>r.id));cursor=result.nextCursor;
  } while(cursor);
  assert.equal(ids.length,45);assert.equal(new Set(ids).size,45);assert.equal(ids.includes(R(90)),false);
  for(const c of h.calls.filter(c=>c[0]==="select")) assert.doesNotMatch(c[2],/reporter_id|storage_path/);
});
test("queue and detail deny unauthorized callers before acquiring a client",async()=>{
  for(const method of ["loadReportQueue","loadReportDetail"]){
    const h=harness({authorized:false});await assert.rejects(()=>h.load("lib/media/report-queue.ts")[method]("id"),/denied/);
    assert.equal(h.calls.some(c=>c[0]==="client"),false);
  }
});
test("footage preview requires existing public eligibility; audit failure stays unavailable",async()=>{
  for(const allowed of [false,true]){
    const h=harness({rows:[row(1)],media:{id:"media-a",media_type:"video"},publicAllowed:allowed,auditFailure:true});
    const result=await h.load("lib/media/report-queue.ts").loadReportDetail(R(1));
    assert.equal(result.ok,true);assert.equal(result.previewState,allowed?"public":"not_public");assert.equal(result.actions,null);
    // Lane 2: the moderator report-page read is excluded; still exactly one media RPC.
    const rpc=h.calls.filter(c=>c[0]==="rpc"&&c[1]!=="moderation_report_detail_page");assert.equal(rpc.length,1);assert.equal(rpc[0][1],"public_media_eligible");
  }
});
test("failed report scan returns no partial groups",async()=>{
  const h=harness({rows:[row(1)],queryError:true});const result=await h.load("lib/media/report-queue.ts").loadReportQueue();
  assert.equal(result.ok,false);assert.equal(result.groups,undefined);
});
test("dismissal calls only audited triage, never publication or removal",async()=>{
  const h=harness();const f=new FormData();f.set("report_id","report");f.set("status","dismissed");f.set("notes"," Internal context ");
  const result=await h.load("app/actions/moderation-reports.ts").triageModerationReportAction({ok:false,message:null},f);
  assert.equal(result.ok,true);assert.match(result.message,/does not take down/);
  const rpc=h.calls.filter(c=>c[0]==="rpc");assert.equal(rpc.length,1);assert.equal(rpc[0][1],"triage_moderation_report");assert.equal(rpc[0][2].p_notes,"Internal context");
});
test("TES-3: detail page binds hide to the report it shows, and offers a retry until a hidden file is secured",async()=>{
  const rows=[{...row(1),status:"resolved"},row(2)];
  // Bound to this page's own report, never another open report listed on it.
  let h=harness({rows,media:{id:"media-a",media_type:"photo",moderation_status:"pending"},publicAllowed:true});
  let html=await renderDetail(h,R(1));
  assert.match(html,/<hide-media-form data-media="media-a" data-report="00000000-0000-4000-8000-000000000001">/);
  assert.doesNotMatch(html,/Media removal unavailable/);
  assert.equal(h.calls.some(c=>c[0]==="storage-state"),false,"no Storage check for live media");
  html=await renderDetail(harness({rows,media:{id:"media-a",media_type:"photo",moderation_status:"pending"}}),R(2));
  assert.match(html,/data-report="00000000-0000-4000-8000-000000000002"/);
  // Hidden and secured: no hide, no retry.
  h=harness({rows,media:{id:"media-a",media_type:"photo",moderation_status:"removed"}});
  html=await renderDetail(h);
  assert.doesNotMatch(html,/<hide-media-form/);
  assert.doesNotMatch(html,/<secure-hidden-media-form/);
  assert.match(html,/This media is hidden/);assert.match(html,/Links shared before the hide no longer work/);
  assert.deepEqual(h.calls.filter(c=>c[0]==="storage-state").map(c=>c[1]),["media-a"]);
  // Hidden but the file move is pending or could not be checked: offer the retry.
  for(const hiddenState of ["pending","unknown"]){
    html=await renderDetail(harness({rows,hiddenState,media:{id:"media-a",media_type:"photo",moderation_status:"removed"}}));
    // The retry form is told whether the file is confirmed pending or could not be checked.
    assert.match(html,new RegExp(`<secure-hidden-media-form data-media="media-a" data-state="${hiddenState}">`),hiddenState);
    assert.doesNotMatch(html,/Links shared before the hide no longer work/);
  }
  html=await renderDetail(harness({rows,mediaError:true}));
  assert.doesNotMatch(html,/<hide-media-form/,"no hide control without loaded media details");
});
test("TES-3: hide calls only the audited hide RPC, requires a reason and reports retries truthfully",async()=>{
  const M="11111111-1111-4111-8111-111111111111", REP=R(7);
  const form=(notes,report=REP)=>{const f=new FormData();f.set("media_id",M);if(report)f.set("report_id",report);f.set("notes",notes);return f;};
  let h=harness();
  let result=await h.load("app/actions/moderation-reports.ts").hideReportedMediaAction({ok:false,message:null},form("  "));
  assert.equal(result.ok,false);assert.equal(h.calls.some(c=>c[0]==="client"),false);
  for(const bad of [{media:"media-a"},{report:"report"}]){
    const f=new FormData();f.set("media_id",bad.media??M);f.set("report_id",bad.report??REP);f.set("notes","x");
    h=harness();result=await h.load("app/actions/moderation-reports.ts").hideReportedMediaAction({},f);
    assert.equal(result.ok,false);assert.equal(h.calls.some(c=>c[0]==="rpc"),false);
  }
  h=harness();result=await h.load("app/actions/moderation-reports.ts").hideReportedMediaAction({},form(" Policy breach "));
  assert.equal(result.ok,true);assert.match(result.message,/Links shared before the hide no longer work/);
  assert.deepEqual(h.calls.filter(c=>c[0]==="secure").map(c=>c[1]),[M],"the stored file is secured after the hide");
  assert.ok(h.calls.findIndex(c=>c[0]==="rpc")<h.calls.findIndex(c=>c[0]==="secure"),"database hide first, then the file move");
  const rpc=h.calls.filter(c=>c[0]==="rpc");assert.equal(rpc.length,1);assert.equal(rpc[0][1],"moderator_hide_media");
  assert.deepEqual({...rpc[0][2]},{p_media_id:M,p_report_id:REP,p_notes:"Policy breach"});
  assert.ok(h.calls.some(c=>c[0]==="refresh"&&c[1]==="/mod/reports/"+REP));
  h=harness();result=await h.load("app/actions/moderation-reports.ts").hideReportedMediaAction({},form("x",""));
  assert.equal(h.calls.filter(c=>c[0]==="rpc")[0][2].p_report_id,null);
  h=harness({rpcError:{message:"moderator role required"}});result=await h.load("app/actions/moderation-reports.ts").hideReportedMediaAction({},form("x"));
  assert.equal(result.ok,false);assert.equal(result.message,"Moderator access required.");assert.equal(h.calls.some(c=>c[0]==="refresh"),false);
  assert.equal(h.calls.some(c=>c[0]==="secure"),false,"no file move when the hide failed");
  // Hidden in the database but the file move failed: say so, never claim links are dead.
  h=harness({secureResult:{ok:false,reason:"storage_error"}});result=await h.load("app/actions/moderation-reports.ts").hideReportedMediaAction({},form("x"));
  assert.equal(result.ok,false);assert.match(result.message,/not secured yet/);assert.match(result.message,/original is kept/);
  h=harness({authorized:false});await assert.rejects(()=>h.load("app/actions/moderation-reports.ts").hideReportedMediaAction({},form("x")),/denied/);
  assert.equal(h.calls.some(c=>c[0]==="client"),false);
});
test("TES-3: the retry secures only valid ids, needs a moderator and reports each outcome",async()=>{
  const M="11111111-1111-4111-8111-111111111111";
  const fd=id=>{const f=new FormData();f.set("media_id",id);return f;};
  let h=harness();let result=await h.load("app/actions/moderation-reports.ts").secureHiddenMediaAction({},fd("nope"));
  assert.equal(result.ok,false);assert.equal(h.calls.some(c=>c[0]==="secure"),false);
  for(const [secureResult,ok,message] of [
    [{ok:true,moved:true},true,/secured/],[{ok:true,moved:false},true,/secured/],
    [{ok:false,reason:"not_hidden"},false,/not hidden/],[{ok:false,reason:"not_found"},false,/not found/],
    [{ok:false,reason:"storage_error"},false,/Nothing was lost/],
  ]){
    h=harness({secureResult});result=await h.load("app/actions/moderation-reports.ts").secureHiddenMediaAction({},fd(M));
    assert.equal(result.ok,ok);assert.match(result.message,message);
    assert.deepEqual(h.calls.filter(c=>c[0]==="secure").map(c=>c[1]),[M]);
  }
  h=harness({authorized:false});await assert.rejects(()=>h.load("app/actions/moderation-reports.ts").secureHiddenMediaAction({},fd(M)),/denied/);
  assert.equal(h.calls.some(c=>c[0]==="secure"),false);
});
test("nonmoderator triage cannot acquire DB client",async()=>{
  const h=harness({authorized:false});await assert.rejects(()=>h.load("app/actions/moderation-reports.ts").triageModerationReportAction({},new FormData()),/denied/);
  assert.equal(h.calls.some(c=>c[0]==="client"),false);
});
test("audit/RPC failure never reports success",async()=>{
  const h=harness({rpcError:{message:"audit insert failed"}});const f=new FormData();f.set("report_id","report");f.set("status","dismissed");
  const result=await h.load("app/actions/moderation-reports.ts").triageModerationReportAction({},f);assert.equal(result.ok,false);
  assert.equal(h.calls.some(c=>c[0]==="refresh"),false);
});
test("optional report explanation is null; anonymous reports never invoke RPC",async()=>{
  for(const user of [true,false]){
    const h=harness({user});const f=new FormData();f.set("media_id","media");f.set("reason","privacy");f.set("details"," ");
    const result=await h.load("app/actions/media-report.ts").submitMediaReportAction({},f);
    assert.equal(result.ok,user);const rpc=h.calls.filter(c=>c[0]==="rpc");assert.equal(rpc.length,user?1:0);
    if(user)assert.equal(rpc[0][2].p_details,null);
  }
});
