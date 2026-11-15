import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
function harness({data=[],error=null,denied=false,throws=false}={}) {
  const calls=[]; const exports={};
  const code=ts.transpileModule(readFileSync(new URL('../src/lib/media/report-queue.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  vm.runInNewContext(code,{exports,require(name){
    if(name==='server-only')return {};
    if(name==='@/lib/auth/guards')return {requireRolesOrRedirect:async roles=>{assert.equal(roles.join(','),'moderator');calls.push('guard');if(denied)throw Error('denied');}};
    if(name==='@/lib/supabase/server')return {createClient:async()=>{calls.push('client');return {from(){throw Error('full report scan forbidden');},rpc:async(name,args)=>{calls.push({name,args});if(throws)throw Error('transport');return {data,error};}};}};
    throw Error(name);
  }});return {calls,load:exports.loadReportQueue};
}
const reason=(text,truncated=false)=>({reason:text,truncated});
const pad=i=>String(i).padStart(12,'0');
const group=(i,table='media_assets',extra={})=>({target_table:table,target_table_truncated:false,target_id:`00000000-0000-0000-0000-${pad(i)}`,report_id:`10000000-0000-0000-0000-${pad(i)}`,report_count:10001,active_count:9999,distinct_reason_count:2,reasons:[reason('privacy'),reason('spam')],...extra});
test('bounded RPC page uses sentinel; cursor is the 20th group report UUID only',async()=>{
  const h=harness({data:Array.from({length:21},(_,i)=>group(i))});const r=await h.load();
  assert.equal(r.ok,true);assert.equal(r.groups.length,20);assert.equal(r.groups[0].count,10001);assert.equal(r.groups[0].activeCount,9999);
  assert.equal(r.groups[0].reasons.join(','),'privacy,spam');assert.equal(r.groups[0].reasonsTruncated,false);
  assert.equal(r.nextCursor,group(19).report_id);assert.deepEqual({...h.calls[2].args},{p_after_report_id:null});
  assert.equal(h.calls[2].name,'moderation_report_groups');
  await h.load(r.nextCursor);assert.deepEqual({...h.calls[5].args},{p_after_report_id:group(19).report_id});
});
test('empty and exact 20 pages have no next cursor; table separates identical UUIDs',async()=>{
  for(const data of [[],Array.from({length:20},(_,i)=>group(i)),[group(1),{...group(1,'profiles'),report_id:'20000000-0000-0000-0000-000000000001'}]]){
    const r=await harness({data}).load();assert.equal(r.ok,true);assert.equal(r.nextCursor,null);assert.equal(new Set(r.groups.map(g=>g.key)).size,data.length);
  }
});
test('hostile, Unicode, empty and long stored target tables are listed, not rejected',async()=>{
  const long='t'.repeat(200);
  const data=[group(1,'!'),group(2,'médias 🌊 <script>'),group(3,''),group(4,long,{target_table_truncated:true}),group(5,'a"b\\c\n')];
  const r=await harness({data}).load();assert.equal(r.ok,true);
  assert.deepEqual(r.groups.map(g=>g.targetTable),['!','médias 🌊 <script>','',long+'…','a"b\\c\n']);
  assert.equal(r.groups[3].targetTableTruncated,true);assert.equal(r.groups[0].count,10001);
  // 200 code points of astral characters are within the cap.
  assert.equal((await harness({data:[group(1,'🌊'.repeat(200))]}).load()).ok,true);
});
test('displayed reasons are capped and truthfully mark cut text and hidden distinct reasons',async()=>{
  const ten=Array.from({length:10},(_,i)=>reason(i===0?'x'.repeat(200):'r'+i,i===0));
  const r=await harness({data:[group(1,'media_assets',{distinct_reason_count:4321,reasons:ten})]}).load();
  assert.equal(r.ok,true);const g=r.groups[0];
  assert.equal(g.count,10001);assert.equal(g.distinctReasonCount,4321);assert.equal(g.reasonsTruncated,true);
  assert.equal(g.reasons.length,11);assert.equal(g.reasons[0],'x'.repeat(200)+'…');assert.equal(g.reasons[1],'r1');
  assert.equal(g.reasons[10],'4311 more reasons not shown');
  const one=await harness({data:[group(1,'media_assets',{distinct_reason_count:11,reasons:ten.slice(1).concat(reason('z'))})]}).load();
  assert.equal(one.groups[0].reasons.at(-1),'1 more reason not shown');
  const exact=await harness({data:[group(1,'media_assets',{distinct_reason_count:10,reasons:ten.slice(1).concat(reason('z'))})]}).load();
  assert.equal(exact.groups[0].reasonsTruncated,false);assert.equal(exact.groups[0].reasons.length,10);
});
test('non-UUID cursors, including legacy table cursors, fail closed before client but after authorization',async()=>{
  const id='10000000-0000-0000-0000-000000000001';
  for(const cursor of ['oops','[]',JSON.stringify(['media_assets',id]),JSON.stringify(['!',id]),'ABCDEF00-0000-0000-0000-000000000001',id+' ',id+'0','x'.repeat(5000),'../'+id]){
    const h=harness();assert.equal((await h.load(cursor)).ok,false);assert.deepEqual(h.calls,['guard']);
  }
});
test('unknown cursor report (RPC 22023) and denial, errors or malformed payloads expose no partial counts',async()=>{
  const denied=harness({denied:true});await assert.rejects(denied.load,/denied/);assert.deepEqual(denied.calls,['guard']);
  const eleven=Array.from({length:11},(_,i)=>reason('r'+i));
  for(const options of [{error:{code:'22023',message:'cursor report not found'}},{error:{}},{throws:true},{data:null},{data:[{...group(1),report_count:-1}]},{data:[{...group(1),active_count:10002}]},{data:Array.from({length:22},(_,i)=>group(i))},
    {data:[group(1),group(1,'profiles')]},
    {data:[group(1,'t'.repeat(201),{target_table_truncated:true})]},
    {data:[group(1,'media_assets',{target_table_truncated:undefined})]},
    {data:[group(1,null)]},
    {data:[group(1,'media_assets',{reasons:eleven,distinct_reason_count:11})]},
    {data:[group(1,'media_assets',{reasons:[reason('y'.repeat(201))]})]},
    {data:[group(1,'media_assets',{reasons:['privacy']})]},
    {data:[group(1,'media_assets',{reasons:[{reason:'p',truncated:'no'}]})]},
    {data:[group(1,'media_assets',{distinct_reason_count:1})]},
    {data:[group(1,'media_assets',{distinct_reason_count:5})]},
    {data:[group(1,'media_assets',{distinct_reason_count:20000})]},
    {data:[group(1,'media_assets',{distinct_reason_count:undefined})]}]){
    const r=await harness(options).load();assert.equal(r.ok,false);assert.equal(r.groups,undefined);
  }
});
