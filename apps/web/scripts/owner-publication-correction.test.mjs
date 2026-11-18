import {test} from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {stripTypeScriptTypes} from 'node:module';import vm from 'node:vm';
const src=new URL('../src/',import.meta.url);
// HERO-45: real capture-time leaf module (not a stub) for single/bulk callers.
const captureTime={...await import('../src/lib/media/capture-time.ts')};
async function pipeline(mode='denied'){
 const counts={prepare:0,upload:0,finalize:0,publish:0};const ids=[];
 const actions={prepareMediaUploadAction:async()=>{counts.prepare++;return {ok:true,mediaId:'11111111-1111-4111-8111-111111111111',storagePath:'dummy/path'}},finalizeMediaUploadAction:async()=>{counts.finalize++;return {ok:true}},markMediaUploadFailedAction:async()=>{},requestMediaPublicationAction:async id=>{counts.publish++;ids.push(id);if(counts.publish===1){if(mode==='unknown')throw Error('lost acknowledgement');return {ok:false,message:'temporarily unavailable'}}return {ok:true,mediaId:id}}};
 const bindings={'@/app/actions/studio':actions,'@/lib/media/upload-rules':{validateMediaFile:()=>({ok:mode!=='invalid',message:'Invalid file',mime:'image/jpeg'})},'@/lib/supabase/client':{createClient:()=>({storage:{from:()=>({upload:async()=>{counts.upload++;return {error:null}}})}})}};
 const context=vm.createContext({console});const mod=new vm.SourceTextModule(stripTypeScriptTypes(readFileSync(new URL('lib/media/upload-client.ts',src),'utf8')),{context});await mod.link(async name=>{const values=bindings[name];assert.ok(values);return new vm.SyntheticModule(Object.keys(values),function(){for(const[k,v]of Object.entries(values))this.setExport(k,v)},{context})});await mod.evaluate();return {upload:mod.namespace.uploadPrivateMediaFile,counts,ids};
}
const input={file:{type:'image/jpeg',size:20,name:'dummy.jpg'},beachId:'dummy',captureTakenLocal:'09:00',captureLocalDate:'2026-11-11',submitForPublic:true};
for(const mode of ['denied','unknown'])test('saved identity survives '+mode+' and retry only republishes',async()=>{const p=await pipeline(mode);const first=await p.upload(input);assert.equal(first.ok,false);assert.equal(first.stage,'publication');assert.ok(first.mediaId);if(mode==='unknown'){assert.equal(first.publication,'unknown');assert.doesNotMatch(first.message,/saved privately/i)}const second=await p.upload({...input,savedMediaId:first.mediaId});assert.equal(second.ok,true);assert.deepEqual(p.counts,{prepare:1,upload:1,finalize:1,publish:2});assert.equal(p.ids[0],p.ids[1])});
test('pre-upload failure establishes no saved identity',async()=>{const p=await pipeline('invalid');const out=await p.upload(input);assert.equal(out.ok,false);assert.equal(out.mediaId,undefined);assert.equal(p.counts.prepare,0)});
for(const file of ['components/studio/single-upload-form.tsx','components/studio/bulk-upload-queue.tsx'])test('actual caller retains saved ID and passes publication-only resume: '+file,()=>{const text=readFileSync(new URL(file,src),'utf8');assert.match(text,/savedMediaId/);assert.match(text,/result\.mediaId/);assert.doesNotMatch(text,/Private upload ready|until moderation publishes/)});
function callerRuntime(source,entry,exports,bindings){
 let cursor=0;const state=[];const hooks={useState(initial){const index=cursor++;if(index>=state.length)state.push(typeof initial==='function'?initial():initial);return [state[index],value=>{state[index]=typeof value==='function'?value(state[index]):value}]},useTransition:()=>[false,fn=>fn()],useCallback:fn=>fn,useMemo:fn=>fn()};
 const prefix=source.slice(0,source.indexOf(entry))+'return '+exports+';\n}';
 const context=vm.createContext({console,crypto:{randomUUID:()=> 'queue-item'},FormData:class{constructor(form){this.form=form}get(key){return this.form[key]}}});
 const mod=new vm.SourceTextModule(stripTypeScriptTypes(prefix),{context});
 hooks.useRef=initial=>hooks.useState(()=>({current:initial}))[0];
 hooks.useSyncExternalStore=(_subscribe,_snapshot,serverSnapshot)=>serverSnapshot();
 const modules=new Map();
 async function link(name){
  if(name==='@/components/use-reliable-submit'||name==='@/components/offline-notice'){
   if(modules.has(name))return modules.get(name);
   const file=name.endsWith('offline-notice')?'components/offline-notice.tsx':'components/use-reliable-submit.ts';
   // Only the unused JSX banner is excluded; execute the actual connectivity store.
   const source=readFileSync(new URL(file,src),'utf8').split('/** A sibling of route content')[0];
   const child=new vm.SourceTextModule(stripTypeScriptTypes(source),{context});
   modules.set(name,child);await child.link(link);return child;
  }
  const values=name==='react'?hooks:bindings[name];assert.ok(values,'unexpected caller import '+name);
  return new vm.SyntheticModule(Object.keys(values),function(){for(const[k,v]of Object.entries(values))this.setExport(k,v)},{context});
 }
 return {async init(){await mod.link(link);await mod.evaluate()},render(name,props){cursor=0;return mod.namespace[name](props)}};
}
for(const mode of ['denied','unknown'])for(const kind of ['single','bulk'])test('actual '+kind+' handlers retain identity across '+mode+' publication retry',async()=>{
 const p=await pipeline(mode);const rules={MEDIA_ALLOWED_MIME:['image/jpeg'],MEDIA_MAX_BYTES:10000,validateMediaFile:()=>({ok:true,mime:'image/jpeg'})};const bindings={'next/navigation':{useRouter:()=>({refresh(){},push(){}})},'@/components/ui-links':{primaryButtonClass:'',secondaryButtonClass:''},'@/lib/media/upload-client':{uploadPrivateMediaFile:p.upload},'@/lib/media/capture-time':captureTime,'@/lib/media/upload-rules':rules,
  // HERO-45 observational Check status control: inert here (no reads are triggered by these handlers).
  './upload-status-check':{createDefaultUploadStatusChecker:()=>({invalidate(){},request(){throw Error('status check must not run during upload/retry')}}),UploadStatusCheck:()=>null}};
 if(kind==='single'){
  const source=readFileSync(new URL('components/studio/single-upload-form.tsx',src),'utf8');const runtime=callerRuntime(source,'\n  return (\n    <form','{runUpload,savedMediaId,lastMediaId}',bindings);await runtime.init();const props={beaches:[{id:'dummy',timezone:'UTC'}]};const form={beach_id:'dummy',capture_local_date:'2026-11-11',capture_taken_local:'09:00',submit_for_public:'on'};
  await runtime.render('SingleUploadForm',props).runUpload(form,input.file);const next=runtime.render('SingleUploadForm',props);assert.ok(next.savedMediaId);assert.equal(next.savedMediaId,next.lastMediaId);await next.runUpload(form,input.file);
 }else{
  const context=vm.createContext({console});const queue=new vm.SourceTextModule(stripTypeScriptTypes(readFileSync(new URL('lib/media/bulk-queue.ts',src),'utf8')),{context});await queue.link(()=>{throw Error('unexpected queue import')});await queue.evaluate();bindings['@/lib/media/bulk-queue']={runBulkUploadJobs:queue.namespace.runBulkUploadJobs};
  // Bulk imports the pure saved-state helpers from the single form; execute that actual non-JSX source.
  const single=readFileSync(new URL('components/studio/single-upload-form.tsx',src),'utf8');const helperStart=single.indexOf('type UploadFailure'),helperEnd=single.indexOf('export function SingleUploadForm');assert.ok(helperStart>0&&helperEnd>helperStart);const helpers=new vm.SourceTextModule(stripTypeScriptTypes(single.slice(helperStart,helperEnd)),{context});await helpers.link(()=>{throw Error('unexpected helper import')});await helpers.evaluate();bindings['./single-upload-form']={SAME_REFUSED_FILE_MESSAGE:helpers.namespace.SAME_REFUSED_FILE_MESSAGE,refusedFileKey:helpers.namespace.refusedFileKey,durationRefusalMessage:helpers.namespace.durationRefusalMessage,nextSavedUploadState:helpers.namespace.nextSavedUploadState,savedUploadMessage:helpers.namespace.savedUploadMessage};
  const source=readFileSync(new URL('components/studio/bulk-upload-queue.tsx',src),'utf8');const runtime=callerRuntime(source,'\n  return (\n    <div','{processQueue,addFiles,items,setSubmitForPublic}',bindings);await runtime.init();const props={beaches:[{id:'dummy',timezone:'UTC'}],drops:[]};runtime.render('BulkUploadQueue',props).setSubmitForPublic(true);runtime.render('BulkUploadQueue',props).addFiles([input.file]);await runtime.render('BulkUploadQueue',props).processQueue();const next=runtime.render('BulkUploadQueue',props);assert.ok(next.items[0].savedMediaId);await next.processQueue([next.items[0].id]);
 }
 assert.deepEqual(p.counts,{prepare:1,upload:1,finalize:1,publish:2});assert.equal(p.ids[0],p.ids[1]);
});

test('publication validates linked parent before receipt mutation and fences non-key edits without reverse waits',()=>{const sql=readFileSync(new URL('../../../supabase/migrations/20261111140000_owner_publication.sql',import.meta.url),'utf8').replace(/--[^\n]*/g,'');const body=sql.slice(sql.indexOf('create function public.publish_owned_media'),sql.indexOf('create function public.withdraw_owned'));assert.match(body,/for no key update/);assert.match(body,/for share nowait;/);assert.doesNotMatch(body,/for key share/);assert.match(body,/capture_taken_at/);assert.ok(body.indexOf('for no key update')<body.indexOf('for share nowait'));assert.ok(body.indexOf('for share nowait')<body.indexOf('insert into public.owner_media_publications'));assert.match(sql,/create or replace function public.media_assets_mark_drop_capture_locked/)});
