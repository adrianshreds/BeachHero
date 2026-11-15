// Offline source-fixture contract only: this does not execute SQL/RLS/triggers.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const fixture=readFileSync(new URL('../../../supabase/tests/rls_surf_drop_capture_lock.sql',import.meta.url),'utf8');
// Parse only this fixture's explicit INSERT column/VALUES lists, not PL/pgSQL.
function splitTop(text){let quote=false,depth=0,start=0;const out=[];for(let i=0;i<text.length;i++){const c=text[i];if(c==="'"){if(quote&&text[i+1]==="'"){i++;continue}quote=!quote}else if(!quote){if(c==='(')depth++;if(c===')')depth--;if(c===','&&depth===0){out.push(text.slice(start,i).trim());start=i+1}}}assert.equal(quote,false);assert.equal(depth,0);out.push(text.slice(start).trim());return out;}
function inserted(table){const found=[];const pattern=new RegExp('insert\\s+into\\s+public\\.'+table+'\\s*\\(([^)]*)\\)\\s*values\\s*([\\s\\S]*?);','gi');for(const match of fixture.matchAll(pattern)){const columns=splitTop(match[1]);for(const tuple of splitTop(match[2])){assert.ok(tuple.startsWith('(')&&tuple.endsWith(')'),'unsupported fixture tuple');const values=splitTop(tuple.slice(1,-1));assert.equal(values.length,columns.length,'fixture INSERT arity');found.push(Object.fromEntries(columns.map((name,i)=>[name,values[i]])))}}return found;}
function literal(value){assert.equal(typeof value,'string','capture instant must be explicitly supplied');assert.match(value,/^'[^']*'$/,'fixture requires literal capture facts');return value.slice(1,-1);}
const media=inserted('media_assets'),drops=inserted('surf_drops');
const linked=media.filter(row=>row.surf_drop_id&&row.surf_drop_id.toLowerCase()!=='null');
for(const row of linked)test('COMP-F1 explicit aligned capture instant for '+row.id,()=>{
 const parent=drops.find(drop=>drop.id===row.surf_drop_id);assert.ok(parent,'fixture parent missing');
 const text=literal(row.capture_taken_at);assert.match(text,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
 const instant=Date.parse(text);assert.ok(Number.isFinite(instant));assert.equal(row.beach_id,parent.beach_id);assert.equal(row.photographer_id,parent.photographer_id);
 assert.equal(row.capture_local_date,parent.capture_local_date);assert.equal(new Intl.DateTimeFormat('en-CA',{timeZone:'America/Los_Angeles',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(instant)),literal(row.capture_local_date));
 assert.ok(instant>=Date.parse(literal(parent.capture_start_at))&&instant<Date.parse(literal(parent.capture_end_at)),'capture outside original parent half-open window');
 if(row.surf_drop_id==='drop_open'){
  const update=fixture.match(/update public\.surf_drops\s+set\s+title = 'Open drop retitled',([\s\S]*?)where id = drop_open;/i);assert.ok(update,'ordinary open window edit missing');
  const start=update[1].match(/capture_start_at\s*=\s*'([^']+)'/i),end=update[1].match(/capture_end_at\s*=\s*'([^']+)'/i);assert.ok(start&&end);assert.ok(instant>=Date.parse(start[1])&&instant<Date.parse(end[1]),'capture outside updated open-drop half-open window');
 }
});
test('fixture contract covers every inserted media/marker branch without dropping cleanup',()=>{
 assert.equal(media.length,3);assert.equal(linked.length,2);
 const active=linked.filter(row=>row.status!=="'removed'"&&!["'rejected'","'removed'"].includes(row.moderation_status)&&(row.visibility==="'public'"||row.moderation_status==="'approved'"));
 assert.deepEqual(active.map(row=>row.id),['media_public']);
 const cleanup=media.find(row=>row.status==="'uploading'");assert.ok(cleanup);assert.equal(cleanup.surf_drop_id,undefined);assert.equal(cleanup.visibility,"'private'");
});

// COMP-F2: source-only contract for a standalone legacy row linked later.
const security=readFileSync(new URL('../../../supabase/tests/rls_security_negatives.sql',import.meta.url),'utf8');
function securityInserted(table){
 const rows=[];const pattern=new RegExp('insert\\s+into\\s+public\\.'+table+'\\s*\\(([^)]*)\\)\\s*values\\s*([\\s\\S]*?);','gi');
 for(const match of security.matchAll(pattern)){
  const columns=splitTop(match[1]),valuesText=match[2].replace(/\s+on\s+conflict\s*\([\s\S]*$/i,'');
  for(const tuple of splitTop(valuesText)){assert.ok(tuple.startsWith('(')&&tuple.endsWith(')'));const values=splitTop(tuple.slice(1,-1));assert.equal(values.length,columns.length);rows.push(Object.fromEntries(columns.map((name,i)=>[name,values[i]])));}
 }
 return rows;
}
function minutesBeforeTransactionNow(expression){
 assert.equal(typeof expression,'string','COMP-F2 rebind requires explicit capture_taken_at');
 const match=expression.match(/^now\(\)\s*-\s*interval\s+'(\d+)\s+(hours|minutes)'$/i);
 assert.ok(match,'fixture must use transaction-stable now() minus an explicit interval');
 return Number(match[1])*(match[2].toLowerCase()==='hours'?60:1);
}
test('COMP-F2 public approved later rebind has a transaction-stable in-window capture instant',()=>{
 const rows=securityInserted('media_assets'),parents=securityInserted('surf_drops');
 const rebinds=[...security.matchAll(/update\s+public\.media_assets\s+set\s+surf_drop_id\s*=\s*(\w+)\s+where\s+id\s*=\s*(\w+)\s*;/gi)];
 assert.equal(rebinds.length,1,'inspect every explicit parent rebind in this named fixture');
 for(const [,parentId,mediaId] of rebinds){
  const row=rows.find(value=>value.id===mediaId),parent=parents.find(value=>value.id===parentId);assert.ok(row&&parent);
  assert.equal(row.visibility,"'public'");assert.equal(row.moderation_status,"'approved'");assert.equal(row.status,"'ready'");assert.equal(row.surf_drop_id,undefined);
  assert.equal(parent.status,"'ready'");for(const key of ['photographer_id','beach_id','capture_local_date'])assert.equal(row[key],parent[key]);
  const offset=minutesBeforeTransactionNow(row.capture_taken_at),start=minutesBeforeTransactionNow(parent.capture_start_at),end=minutesBeforeTransactionNow(parent.capture_end_at);
  assert.ok(start>end);assert.ok(offset<=start&&offset>end,'capture must fit [now()-3h, now()-2h), including transaction/day boundaries');
 }
});
test('COMP-F2 preserves private pending setup and standalone forbidden client insert branches',()=>{
 const rows=securityInserted('media_assets');assert.equal(rows.length,3);
 const privateRow=rows.find(row=>row.id==='private_media');assert.ok(privateRow);assert.equal(privateRow.visibility,"'private'");assert.equal(privateRow.moderation_status,"'pending'");assert.equal(privateRow.surf_drop_id,undefined);assert.ok(privateRow.capture_taken_at===undefined||privateRow.capture_taken_at.toLowerCase()==='null');
 const forbidden=rows.find(row=>row.id===undefined);assert.ok(forbidden);assert.equal(forbidden.visibility,"'public'");assert.equal(forbidden.moderation_status,"'approved'");assert.equal(forbidden.surf_drop_id,undefined);assert.equal(forbidden.capture_taken_at,undefined);
});
