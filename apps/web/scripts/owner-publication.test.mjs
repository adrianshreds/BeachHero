import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
// HERO-45: real capture-time leaf module (not a stub) for studio.ts imports.
const captureTime={...await import('../src/lib/media/capture-time.ts')};
const id='11111111-1111-4111-8111-111111111111';
async function load(file,bindings){
 const context=vm.createContext({console,Response,Request,ArrayBuffer});
 const mod=new vm.SourceTextModule(stripTypeScriptTypes(readFileSync(new URL('../src/'+file,import.meta.url),'utf8')),{context});
 await mod.link(async name=>{const values=bindings[name];if(!values)throw Error('Unexpected import '+name);return new vm.SyntheticModule(Object.keys(values),function(){for(const [key,value] of Object.entries(values))this.setExport(key,value);},{context});});await mod.evaluate();return mod.namespace;
}
async function action({error=null,data=id,guest=false}={}){
 const calls=[];const chain={select(){return this},eq(){return this},update(value){calls.push(['update',value]);return this},maybeSingle:async()=>({data:{id,photographer_id:'owner',status:'ready',moderation_status:'pending'}}),then(fn){return Promise.resolve({error:null}).then(fn)}};
 const supabase={from(){return chain},rpc:async(name,args)=>{calls.push([name,args]);return {data,error}}};
 const mod=await load('app/actions/studio.ts',{'next/cache':{revalidatePath(){}},'@/lib/auth/beach-time':{BeachTimeError:Error,beachLocalRangeToUtc(){},formatDateInTimeZone(){},zonedWallTimeToUtc(){}},'@/lib/auth/guards':{requireRolesOrRedirect:async()=>{if(guest)throw Error('AUTH_REQUIRED');return {userId:'owner'}}},'@/lib/media/drop-capture-lock':{isSurfDropCaptureLocked(){}},'@/lib/media/capture-time':captureTime,'@/lib/media/upload-rules':{MEDIA_MAX_BYTES:52428800,MEDIA_PRIVATE_BUCKET:'media-private',assertOwnedStoragePath(){},buildPrivateMediaPath(){},validateMediaFile(){}},'@/lib/media/video-duration':{verifyStoredVideoDuration:async()=>{throw Error('photo publication must not read video bytes')}},'@/lib/media/trusted-video-duration':{measureAndRecordVideoDuration:async()=>{throw Error('photo publication must not read video bytes')},isStaleDurationError:()=>false},'@/lib/supabase/admin':{createAdminClient:()=>{throw Error('photo publication must not use the service role')}},'@/lib/supabase/server':{createClient:async()=>supabase}});return {mod,calls};
}
test('explicit publication uses owner RPC, never fabricated approval or table mutation',async()=>{const {mod,calls}=await action();const out=await mod.requestMediaPublicationAction(id);assert.equal(out.ok,true);assert.equal(calls[0][0],'publish_owned_media');assert.equal(calls.length,1);});
for(const reason of ['foreign owner','uploading','missing object','rejected','removed'])test('DB denial is not reported published: '+reason,async()=>{const {mod}=await action({error:{message:reason},data:null});assert.equal((await mod.requestMediaPublicationAction(id)).ok,false)});
test('guest acquires no RPC',async()=>{const {mod,calls}=await action({guest:true});await assert.rejects(mod.requestMediaPublicationAction(id),/AUTH_REQUIRED/);assert.equal(calls.length,0)});
test('invalid ID acquires no RPC',async()=>{const {mod,calls}=await action();assert.equal((await mod.requestMediaPublicationAction('invalid')).ok,false);assert.equal(calls.length,0)});
test('malformed success cannot broaden publication',async()=>{const {mod}=await action({data:'foreign'});assert.equal((await mod.requestMediaPublicationAction(id)).ok,false)});
test('owner withdrawal uses scoped receipt RPC',async()=>{const {mod,calls}=await action();assert.equal((await mod.keepMediaPrivateAction(id)).ok,true);assert.equal(calls[0][0],'withdraw_owned_media_publication')});
async function delivery({listed=true,resolved=true}={}){
 let reads=0;let rpc=0;
 const session={from:()=>({select(){return this},eq(){return this},maybeSingle:async()=>({data:listed?{id,media_type:'photo'}:null})})};
 const admin={from:()=>({select(){return this},eq(){return this},maybeSingle:async()=>({data:{storage_bucket:'media-private',storage_path:'owner/private',status:'ready',visibility:'private',moderation_status:'pending'}})}),rpc:async()=>{rpc++;return {data:resolved?[{storage_bucket:'media-private',storage_path:'owner/private',media_type:'photo',content_type:'image/jpeg'}]:[],error:null}},storage:{from:()=>({download:async()=>{reads++;return {data:{arrayBuffer:async()=>new ArrayBuffer(2)}}}})}};
 const mod=await load('lib/media/delivery.ts',{'server-only':{},'@/lib/supabase/server':{createClient:async()=>session},'@/lib/supabase/admin':{createAdminClient:()=>admin}});
 return {out:await mod.loadPublicGalleryContent(id),reads,rpc};
}
test('anonymous explicit-owner gallery member gets proxied bytes from private bucket',async()=>{const {out,reads,rpc}=await delivery();assert.equal(out.ok,true);assert.equal(reads,1);assert.equal(rpc,1);assert.ok(!JSON.stringify(out).includes('owner/private'))});
test('historical private/pending unlisted acquires no bytes/resolver',async()=>{const x=await delivery({listed:false});assert.equal(x.out.ok,false);assert.equal(x.reads,0);assert.equal(x.rpc,0)});
test('takedown between listing and resolver acquires no bytes',async()=>{const x=await delivery({resolved:false});assert.equal(x.out.ok,false);assert.equal(x.reads,0)});
