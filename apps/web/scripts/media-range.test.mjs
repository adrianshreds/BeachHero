import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
const src=new URL('../src/',import.meta.url);
const id='11111111-1111-4111-8111-111111111111';
const payload=Uint8Array.from([0,255,1,128,3,4,5,6,7,8]).buffer;
const request=(range,ifRange,method='GET')=>{const headers=new Headers();if(range!==undefined)headers.set('Range',range);if(ifRange!==undefined)headers.set('If-Range',ifRange);return new Request('https://example.test/api/media/'+id+'/content',{method,headers})};
async function modules(result={ok:true,bytes:payload,contentType:'video/mp4',mediaType:'video'}){
 const calls=[];const context=vm.createContext({Request,Response,Headers,console});const cache=new Map();
 async function load(file){if(cache.has(file))return cache.get(file);const mod=new vm.SourceTextModule(stripTypeScriptTypes(readFileSync(new URL(file,src),'utf8')),{context});cache.set(file,mod);await mod.link(async name=>{
  if(name==='@/lib/media/delivery')return new vm.SyntheticModule(['loadPublicGalleryContent'],function(){this.setExport('loadPublicGalleryContent',async actualId=>{calls.push(actualId);return result})},{context});
  assert.equal(name,'@/lib/media/range-response');return load('lib/media/range-response.ts');
 });return mod;}
 return {calls,async helper(){const m=await load('lib/media/range-response.ts');await m.evaluate();return m.namespace.authorizedMediaRangeResponse},async route(req,actualId=id){const m=await load('app/api/media/[id]/content/route.ts');if(m.status!=='evaluated')await m.evaluate();return m.namespace.GET(req,{params:Promise.resolve({id:actualId})})}};
}
function common(response,type='video/mp4'){
 assert.equal(response.headers.get('Cache-Control'),'private, no-store, max-age=0');assert.equal(response.headers.get('X-Content-Type-Options'),'nosniff');assert.equal(response.headers.get('Content-Type'),type);assert.equal(response.headers.get('Accept-Ranges'),'bytes');
 assert.equal(response.headers.get('ETag'),null);assert.equal(response.headers.get('Last-Modified'),null);assert.equal(response.headers.get('Location'),null);
}
const cases=[
 ['bounded','bytes=1-3',206,[255,1,128],'bytes 1-3/10'],
 ['open','bytes=7-',206,[6,7,8],'bytes 7-9/10'],
 ['suffix','bytes=-3',206,[6,7,8],'bytes 7-9/10'],
 ['suffix larger than body','bytes=-999',206,Array.from(new Uint8Array(payload)),'bytes 0-9/10'],
 ['clamped end','bytes=8-999',206,[7,8],'bytes 8-9/10'],
 ['last single byte','bytes=9-9',206,[8],'bytes 9-9/10'],
 ['zero single byte','bytes=0-0',206,[0],'bytes 0-0/10'],
 ['leading zeros','bytes=0001-0002',206,[255,1],'bytes 1-2/10'],
 ['case-insensitive unit','BYTES=0-1',206,[0,255],'bytes 0-1/10'],
 ['start at length','bytes=10-',416,[],'bytes */10'],
 ['zero suffix','bytes=-0',416,[],'bytes */10'],
 ['huge safe start','bytes=90071992547409931234567890-',416,[],'bytes */10'],
 ['huge safe end','bytes=8-90071992547409931234567890',206,[7,8],'bytes 8-9/10'],
 ['huge safe suffix','bytes=-90071992547409931234567890',206,Array.from(new Uint8Array(payload)),'bytes 0-9/10'],
];
for(const [name,range,status,expected,contentRange] of cases)test('actual helper '+name,async()=>{const m=await modules();const helper=await m.helper();const response=helper(request(range),payload,'video/mp4');assert.equal(response.status,status);common(response);assert.equal(response.headers.get('Content-Range'),contentRange);assert.equal(response.headers.get('Content-Length'),String(expected.length));assert.deepEqual(Array.from(new Uint8Array(await response.arrayBuffer())),expected)});
for(const range of [undefined,'','bytes=','bytes=-','bytes=4-2','bytes=0-1,4-5','items=0-1','bytes=1.5-2','bytes=+1-2','bytes=1 - 2','bytes=0-1junk','bytes='+ '9'.repeat(1100)+'-'])test('full fallback '+String(range).slice(0,40),async()=>{const m=await modules();const helper=await m.helper();const response=helper(request(range),payload,'image/png');assert.equal(response.status,200);common(response,'image/png');assert.equal(response.headers.get('Content-Length'),'10');assert.equal(response.headers.get('Content-Range'),null);assert.deepEqual(Array.from(new Uint8Array(await response.arrayBuffer())),Array.from(new Uint8Array(payload)))});
for(const ifRange of ['"unknown-tag"','Wed, 11 Nov 2026 00:00:00 GMT',''])test('If-Range ignored conservatively '+ifRange,async()=>{const m=await modules();const helper=await m.helper();const response=helper(request('bytes=0-0',ifRange),payload,'video/mp4');assert.equal(response.status,200);assert.equal(response.headers.get('Content-Length'),'10');assert.equal(response.headers.get('Content-Range'),null)});
for(const range of [undefined,'bytes=0-0','bytes=-1','bytes=-0'])test('empty representation '+range,async()=>{const m=await modules();const helper=await m.helper();const response=helper(request(range),new ArrayBuffer(0),'video/mp4');assert.equal(response.status,range===undefined?200:416);assert.equal(response.headers.get('Content-Length'),'0');assert.equal(response.headers.get('Content-Range'),range===undefined?null:'bytes */0');assert.equal((await response.arrayBuffer()).byteLength,0)});
test('actual public route applies helper after delivery',async()=>{const m=await modules();const response=await m.route(request('bytes=1-3'));assert.deepEqual(m.calls,[id]);assert.equal(response.status,206);common(response);assert.deepEqual(Array.from(new Uint8Array(await response.arrayBuffer())),[255,1,128])});
for(const status of [401,403,404,500])for(const range of ['bytes=999-','bytes=invalid','bytes=0-1,3-4'])test('actual denial unchanged before range status='+status+' '+range,async()=>{const m=await modules({ok:false,status,message:'Media unavailable.'});const response=await m.route(request(range));assert.deepEqual(m.calls,[id]);assert.equal(response.status,status);assert.equal(await response.text(),'Media unavailable.');for(const header of ['Content-Length','Content-Range','Accept-Ranges'])assert.equal(response.headers.get(header),null)});
test('actual route authorizes on each request, including 416',async()=>{const m=await modules();assert.equal((await m.route(request('bytes=100-'))).status,416);assert.equal((await m.route(request('bytes=0-0'))).status,206);assert.deepEqual(m.calls,[id,id])});
test('invalid media ID keeps prior400 without delivery or representation length',async()=>{const m=await modules();const response=await m.route(request('bytes=999-'),'invalid');assert.equal(response.status,400);assert.deepEqual(m.calls,[]);assert.equal(response.headers.get('Content-Length'),null)});

function errorHeaders(response){
 assert.equal(response.headers.get('Cache-Control'),'private, no-store, max-age=0');
 assert.equal(response.headers.get('X-Content-Type-Options'),'nosniff');
 for(const header of ['Content-Length','Content-Range','Accept-Ranges'])assert.equal(response.headers.get(header),null);
 assert.notEqual(response.headers.get('Content-Type'),'video/mp4');
}
for(const status of [400,401,403,404,500])test('RANGE-F1 actual error '+status+' explicitly forbids caching',async()=>{
 const m=await modules({ok:false,status,message:'Media unavailable.'});
 const response=await m.route(request('bytes=999-'),status===400?'invalid':id);
 assert.equal(response.status,status);assert.equal(await response.text(),status===400?'Invalid media id':'Media unavailable.');
 assert.deepEqual(m.calls,status===400?[]:[id]);errorHeaders(response);
});
for(const status of [401,403,404,500])test('RANGE-F1 actual success then denial '+status+' has fresh policy and no media headers',async()=>{
 const result={ok:true,bytes:payload,contentType:'video/mp4',mediaType:'video'};const m=await modules(result);
 const success=await m.route(request('bytes=1-3'));assert.equal(success.status,206);common(success);
 assert.deepEqual(Array.from(new Uint8Array(await success.arrayBuffer())),[255,1,128]);
 Object.assign(result,{ok:false,status,message:'Media unavailable.'});
 const denied=await m.route(request('bytes=999-'));assert.equal(denied.status,status);assert.equal(await denied.text(),'Media unavailable.');
 assert.deepEqual(m.calls,[id,id]);errorHeaders(denied);
});
