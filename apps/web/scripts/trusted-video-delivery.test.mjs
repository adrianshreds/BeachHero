// HERO-80: public video delivery serves bytes only for the object that is
// eligible. Identity is read before and after the download (from exactly that
// location) and eligibility is re-checked afterwards. Photos keep the earlier
// path (scripts/owner-publication.test.mjs). Fake clients, no network.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';

const id='11111111-1111-4111-8111-111111111111';
const path='owner/clip.mp4';
async function load(file,bindings){
 const context=vm.createContext({console,Response,Request,ArrayBuffer});
 const mod=new vm.SourceTextModule(stripTypeScriptTypes(readFileSync(new URL('../src/'+file,import.meta.url),'utf8')),{context});
 await mod.link(async name=>{const values=bindings[name];if(!values)throw Error('Unexpected import '+name);return new vm.SyntheticModule(Object.keys(values),function(){for(const [key,value] of Object.entries(values))this.setExport(key,value);},{context});});
 await mod.evaluate();return mod.namespace;
}
const ident=(over={})=>({data:{object_id:'obj-1',object_version:'v-1',object_size:2,bucket_id:'media-private',name:path,...over},error:null});

async function deliver({identities=[ident(),ident()],eligible={data:true,error:null},mediaType='video'}={}){
 const rpcs=[];const reads=[];const queue=[...identities];
 const session={from:()=>({select(){return this},eq(){return this},maybeSingle:async()=>({data:{id,media_type:mediaType}})})};
 const admin={
  rpc:async(name)=>{rpcs.push(name);
   if(name==='resolve_public_gallery_storage')return {data:[{storage_bucket:'media-private',storage_path:path,media_type:mediaType,content_type:'video/mp4'}],error:null};
   if(name==='trusted_media_object_identity')return queue.length>1?queue.shift():queue[0];
   if(name==='public_media_eligible')return eligible;
   throw Error('unexpected rpc '+name);},
  storage:{from:bucket=>({download:async p=>{reads.push(bucket+'/'+p);return {data:{arrayBuffer:async()=>new ArrayBuffer(2)}}}})},
 };
 const mod=await load('lib/media/delivery.ts',{'server-only':{},'@/lib/supabase/server':{createClient:async()=>session},'@/lib/supabase/admin':{createAdminClient:()=>admin}});
 return {out:await mod.loadPublicGalleryContent(id),rpcs,reads};
}

test('video: stable identity at the resolved location and still eligible is served',async()=>{
 const x=await deliver();
 assert.equal(x.out.ok,true);
 assert.deepEqual(x.reads,['media-private/'+path]);
 assert.deepEqual(x.rpcs,['resolve_public_gallery_storage','trusted_media_object_identity','trusted_media_object_identity','public_media_eligible']);
});
test('video: object replaced during the download is not served',async()=>{
 const x=await deliver({identities:[ident(),ident({object_version:'v-2'})]});
 assert.equal(x.out.ok,false);assert.equal(x.out.status,404);
});
test('video: delete + re-upload during the download (new object id) is not served',async()=>{
 const x=await deliver({identities:[ident(),ident({object_id:'obj-2'})]});
 assert.equal(x.out.ok,false);
});
test('video: identity at a different location than the resolved path reads no bytes',async()=>{
 const x=await deliver({identities:[ident({name:'owner/other.mp4'})]});
 assert.equal(x.out.ok,false);assert.deepEqual(x.reads,[]);
});
test('video: eligibility lost by the end of the download is not served',async()=>{
 const x=await deliver({eligible:{data:false,error:null}});
 assert.equal(x.out.ok,false);
 const y=await deliver({eligible:{data:null,error:{message:'boom'}}});
 assert.equal(y.out.ok,false);
});
test('video: identity lookup error reads no bytes',async()=>{
 const x=await deliver({identities:[{data:null,error:{code:'PGRST301',message:'jwt'}}]});
 assert.equal(x.out.ok,false);assert.deepEqual(x.reads,[]);
});
test('rollout: before the HERO-80 migration (function missing) the earlier delivery is kept',async()=>{
 const x=await deliver({identities:[{data:null,error:{code:'PGRST202',message:'missing'}}]});
 assert.equal(x.out.ok,true);
 assert.deepEqual(x.rpcs,['resolve_public_gallery_storage','trusted_media_object_identity']);
});
test('photo delivery never calls the HERO-80 identity or eligibility re-check',async()=>{
 const x=await deliver({mediaType:'photo'});
 assert.equal(x.out.ok,true);
 assert.deepEqual(x.rpcs,['resolve_public_gallery_storage']);
});
