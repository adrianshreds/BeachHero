/* eslint-disable @typescript-eslint/no-explicit-any -- Dynamic actual-module VM and injected SDK boundary only. */
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import vm from "node:vm";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
const require=createRequire(import.meta.url),ts=require("typescript");
const galleryPath="src/lib/media/gallery.ts",beachPath="src/app/beaches/[slug]/page.tsx",resultsPath="src/app/onboarding/find-footage/results/page.tsx";
const REQUEST="00000000-0000-0000-0000-000000000001",USER="00000000-0000-0000-0000-000000000002";
// Synthetic canonical media UUIDs: the public lookup refuses non-UUID ids before any query (HERO-68).
const TARGET="00000000-0000-4000-8000-0000000000a1",MISSING="00000000-0000-4000-8000-0000000000a2";
function row(id:string,date="2024-02-29",beach="rincon"){return {id,beach_slug:beach,beach_name:"Rincón",media_type:"photo",photographer_display_name:"Synthetic photographer",capture_local_date:date,width_px:null,height_px:null,duration_seconds:null,storage_path:"NEVER-PROJECT",surfer_id:"NEVER-PROJECT"};}
function setup(options:any={}){
 const calls:any[]=[],rendered:any[]=[];let authCalls=0,clientCalls=0;
 const request={id:REQUEST,surfer_id:USER,status:"searching",local_surf_date:"2024-02-29",beaches:{name:"Rincón",slug:"rincon",timezone:"UTC"},...options.request};
 const client={auth:{getUser:async()=>{authCalls++;if(options.forbidAuth)throw Error("public_auth_forbidden");return {data:{user:options.guest?null:{id:USER}}};}},from:(table:string)=>{
  assert.ok(["media_public_gallery","footage_search_requests"].includes(table),"unexpected/private query");
  let rows=table==="media_public_gallery"?[...(options.rows??[row(TARGET)])]:[request];let start=0,end=Infinity;const orders:any[]=[];const q:any={};
  q.select=(s:string)=>{calls.push([table,"select",s]);return q;};
  q.eq=(key:string,value:unknown)=>{calls.push([table,"eq",key,value]);rows=rows.filter(r=>r[key]===value);return q;};
  q.order=(key:string,config:any)=>{calls.push([table,"order",key,config]);orders.push([key,config.ascending]);return q;};
  q.range=(a:number,b:number)=>{calls.push([table,"range",a,b]);start=a;end=b;return q;};
  const result=()=>{rows.sort((a,b)=>{for(const [key,asc] of orders){const cmp=String(a[key]).localeCompare(String(b[key]));if(cmp)return asc?cmp:-cmp;}return 0;});return {data:rows.slice(start,end+1),error:options.error&&table==="media_public_gallery"?{message:"PRIVATE_BACKEND_ERROR"}:null};};
  q.then=(yes:any,no:any)=>Promise.resolve(result()).then(yes,no);q.maybeSingle=async()=>{const r=result();return {...r,data:r.data[0]??null};};return q;
 }};
 const loaded:Record<string,any>={};
 const boundary:Record<string,any>={
  "react/jsx-runtime":require("react/jsx-runtime"),"react":React,"server-only":{},
  "next/link":{__esModule:true,default:({href,children,...props}:any)=>React.createElement("a",{href,...props},children)},
  "next/navigation":{notFound:()=>{throw Error("NOT_FOUND");},redirect:(url:string)=>{throw Error("REDIRECT:"+url);}},
  "@/lib/supabase/server":{createClient:async()=>{clientCalls++;return client;}},"@/lib/supabase/admin":{createAdminClient:()=>{throw Error("privileged_client_forbidden");}},
  "@/lib/media/footage-inbox":{listFootageInbox:async()=>({ok:false,items:[],message:"Synthetic private matcher unavailable"})},
  "@/components/footage-inbox":{FootageInboxList:(props:any)=>{rendered.push(props.result);return React.createElement("p",null,"PRIVATE SECTION UNCHANGED");}},
  "@/components/auth-form":{AuthForm:({children}:any)=>React.createElement("div",null,children)},
  "@/components/media-report-form":{MediaReportForm:({returnTo,mediaId}:any)=>React.createElement("a",{href:returnTo,"data-report-id":mediaId},"Cancel report")},
  "@/app/actions/onboarding":{cancelFindFootageAction:()=>{throw Error("mutation_forbidden");}},
 };
 function load(name:string):any{
  if(name in boundary)return boundary[name];if(name in loaded)return loaded[name];
  const path=name.startsWith("@/")?"src/"+name.slice(2):name;
  assert.ok(path.startsWith("src/")&&!path.includes(".."));const file=resolve(path+(path.endsWith(".ts")||path.endsWith(".tsx")?"":existsSync(resolve(path+".ts"))?".ts":".tsx"));
  const code=ts.transpileModule(readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
  const sandboxModule={exports:{}};vm.runInNewContext(code,{module:sandboxModule,exports:sandboxModule.exports,require:load,Date,Intl,URL,URLSearchParams,console},{filename:file,timeout:1000});return loaded[name]=sandboxModule.exports;
 }
 return {calls,rendered,load,authCalls:()=>authCalls,clientCalls:()=>clientCalls};
}
function hrefs(html:string){return [...html.matchAll(/href="([^"]*)"/g)].map(match=>match[1].replaceAll('&amp;','&'));}
const detailPath='src/app/beaches/[slug]/media/[id]/page.tsx';
for(const date of ['2024-02-29',undefined,'2023-02-29','1900-02-29','2024-04-31',['2024-02-29'],['2024-02-29','2024-03-01'],'//evil.test/?x=1','2024-02-29&report=1',null,42,{}]){
 test(`navigation context actual detail guest/report/cancel ${JSON.stringify(date)}`,async()=>{
  const selected=date==='2024-02-29'?'?captureDate=2024-02-29':'';
  const beach='/beaches/rincon'+selected,detail='/beaches/rincon/media/'+TARGET+selected;
  const report=detail+(selected?'&':'?')+'report=1';
  for(const guest of [true,false]){
   const s=setup({guest}),page=s.load(detailPath).default;
   const html=renderToStaticMarkup(await page({params:Promise.resolve({slug:'rincon',id:TARGET}),searchParams:Promise.resolve({captureDate:date})}));
   const links=hrefs(html);assert.equal(links.filter(href=>href===beach).length,2,'beach breadcrumb and Back preserve only valid context');
   if(guest){const sign=links.find(href=>href.startsWith('/sign-in?'));if(!sign)throw Error('missing sign-in continuation');const url=new URL(sign,'https://local.test');assert.equal(url.searchParams.get('next'),report);assert.equal(s.load('src/lib/auth/safe-redirect.ts').safeRedirectPath(url.searchParams.get('next')),report);}
   else assert.ok(links.includes(report),'report link composes captureDate and report without second question mark');
   assert.ok(s.calls.some(call=>call[1]==='eq'&&call[2]==='id'&&call[3]===TARGET));assert.ok(!s.calls.some(call=>call[1]==='eq'&&call[2]==='capture_local_date'),'navigation date is never an eligibility filter');
  }
  const signed=setup(),html=renderToStaticMarkup(await signed.load(detailPath).default({params:Promise.resolve({slug:'rincon',id:TARGET}),searchParams:Promise.resolve({captureDate:date,report:'1'})}));
  assert.ok(hrefs(html).includes(detail),'report boundary receives date-preserving cancel returnTo');assert.match(html,new RegExp(`data-report-id="${TARGET}"`));assert.doesNotMatch(html,/>Report content</);
 });
}
for(const mode of ['guest','member','form'])test(`selected-date actual ${mode} report continuation preserves context independently`,async()=>{
 const s=setup({guest:mode==='guest'}),query={captureDate:'2024-02-29',...(mode==='form'?{report:'1'}:{})};
 const html=renderToStaticMarkup(await s.load(detailPath).default({params:Promise.resolve({slug:'rincon',id:TARGET}),searchParams:Promise.resolve(query)}));
 const detail='/beaches/rincon/media/'+TARGET+'?captureDate=2024-02-29',report=detail+'&report=1';
 if(mode==='guest'){const sign=hrefs(html).find(href=>href.startsWith('/sign-in?'));if(!sign)throw Error('missing sign-in continuation');assert.equal(new URL(sign,'https://local.test').searchParams.get('next'),report);}
 else assert.ok(hrefs(html).includes(mode==='form'?detail:report));
});
test('actual gallery card carries leap-date context with safe local segment encoding; invalid dates drop',()=>{
 const s=setup(),Gallery=s.load('src/components/public-gallery.tsx').PublicGallery;
 for(const captureLocalDate of ['2024-02-29',undefined,'2023-02-29',['2024-02-29'],'//evil.test',null]){
  const html=renderToStaticMarkup(React.createElement(Gallery,{beachName:'Synthetic',beachSlug:'rin/con?#',captureLocalDate,result:{ok:true,items:[{id:'id/one?x#',mediaType:'photo',captureLocalDate:'2024-02-29',publicUrl:'/api/media/local/content',photographerDisplayName:'Synthetic'}]}}));
  assert.ok(hrefs(html).includes('/beaches/rin%2Fcon%3F%23/media/id%2Fone%3Fx%23'+(captureLocalDate==='2024-02-29'?'?captureDate=2024-02-29':'')));
 }
});
test('actual unavailable detail breadcrumb retains valid date, and wrong-beach authorization remains independent',async()=>{
 const s=setup({rows:[]});const html=renderToStaticMarkup(await s.load(detailPath).default({params:Promise.resolve({slug:'rincon',id:MISSING}),searchParams:Promise.resolve({captureDate:'2024-02-29'})}));assert.ok(hrefs(html).includes('/beaches/rincon?captureDate=2024-02-29'));assert.match(html,/Media unavailable/);
 for(const captureDate of ['2024-02-29',['2024-02-29'],'//evil.test']){const foreign=setup({rows:[row(TARGET,'2024-02-29','trestles')]});await assert.rejects(()=>foreign.load(detailPath).default({params:Promise.resolve({slug:'rincon',id:TARGET}),searchParams:Promise.resolve({captureDate})}),/NOT_FOUND/);}
});
test('actual filtered beach-gallery-detail-back roundtrip and discovery caller retain selected date',async()=>{
 const s=setup({guest:true}),beachHTML=renderToStaticMarkup(await s.load(beachPath).default({params:Promise.resolve({slug:'rincon'}),searchParams:Promise.resolve({captureDate:'2024-02-29'})}));
 const itemHref=hrefs(beachHTML).find(href=>href.includes('/media/'+TARGET));if(!itemHref)throw Error('missing gallery detail link');const itemURL=new URL(itemHref,'https://local.test');assert.equal(itemURL.searchParams.get('captureDate'),'2024-02-29');
 const detailHTML=renderToStaticMarkup(await s.load(detailPath).default({params:Promise.resolve({slug:'rincon',id:TARGET}),searchParams:Promise.resolve(Object.fromEntries(itemURL.searchParams))}));assert.equal(hrefs(detailHTML).filter(href=>href==='/beaches/rincon?captureDate=2024-02-29').length,2);
 const results=setup();const resultHTML=renderToStaticMarkup(await results.load(resultsPath).default({searchParams:Promise.resolve({requestId:REQUEST})}));assert.ok(hrefs(resultHTML).includes('/beaches/rincon/media/'+TARGET+'?captureDate=2024-02-29'));
});
const newer=()=>Array.from({length:48},(_,i)=>row(`new-${i}`,"2025-01-01"));
test("actual loader returns older requested day behind 48 newer rows",async()=>{const s=setup({rows:[...newer(),row("older-target")]});const r=await s.load(galleryPath).listPublicGalleryForBeach("rincon",{captureLocalDate:"2024-02-29"});assert.equal(r.ok,true);assert.deepEqual(Array.from(r.items,(i:any)=>i.id),["older-target"]);assert.ok(s.calls.findIndex(c=>c[1]==="eq"&&c[2]==="capture_local_date")<s.calls.findIndex(c=>c[1]==="range"));});
for(const date of ["2023-02-29","1900-02-29","2024-04-31","2024-00-01","2024-13-01","0000-01-01","2024-2-29","2024-02-29T00:00:00Z","2024-02-29' OR true","",null,["2024-02-29"]])test(`invalid supplied date ${JSON.stringify(date)} never broadens query`,async()=>{const s=setup();const r=await s.load(galleryPath).listPublicGalleryForBeach("rincon",{captureLocalDate:date});assert.equal(r.ok,false);assert.equal(r.items.length,0);assert.equal(s.calls.length,0);});
for(const date of ["2024-02-29","2000-02-29","0001-01-01","9999-12-31"])test(`valid Gregorian ${date}`,async()=>{const s=setup({rows:[row("yes",date),row("wrong-beach",date,"trestles"),row("wrong-day","2022-01-01")]});const r=await s.load(galleryPath).listPublicGalleryForBeach("rincon",{captureLocalDate:date});assert.equal(r.ok,true);assert.deepEqual(Array.from(r.items,(i:any)=>i.id),["yes"]);});
test("no date keeps original unfiltered limit; exact safe projection/proxy and tie ordering",async()=>{const s=setup({rows:[row("z"),row("a")]});const r=await s.load(galleryPath).listPublicGalleryForBeach("rincon",{limit:500,offset:0});assert.deepEqual(Array.from(r.items,(i:any)=>i.id),["a","z"]);assert.ok(s.calls.some(c=>c[1]==="range"&&c[2]===0&&c[3]===95));assert.equal(r.items[0].publicUrl,"/api/media/a/content");assert.ok(!JSON.stringify(r).includes("NEVER-PROJECT"));assert.equal(s.calls.find(c=>c[1]==="select")[2],"id, beach_slug, beach_name, media_type, photographer_display_name, capture_local_date, width_px, height_px, duration_seconds");assert.ok(!s.calls.some(c=>c[1]==="eq"&&c[2]==="capture_local_date"));});
test("actual loader distinguishes empty, backend error and no private error leak",async()=>{for(const error of [false,true]){const s=setup({rows:[],error});const r=await s.load(galleryPath).listPublicGalleryForBeach("rincon",{captureLocalDate:"2024-02-29"});assert.equal(r.ok,!error);assert.equal(r.items.length,0);assert.ok(!JSON.stringify(r).includes("PRIVATE_BACKEND_ERROR"));}});
test("actual beach page renders guest GET date form, reset, approved card and credit",async()=>{const s=setup({forbidAuth:true,rows:[...newer(),row("older-target")]});const tree=await s.load(beachPath).default({params:Promise.resolve({slug:"rincon"}),searchParams:Promise.resolve({captureDate:"2024-02-29"})});const html=renderToStaticMarkup(tree);assert.match(html,/method="get"/);assert.match(html,/type="date"/);assert.match(html,/name="captureDate"/);assert.match(html,/htmlFor=|for="capture-date"/);assert.match(html,/value="2024-02-29"/);assert.match(html,/Clear date filter/);assert.match(html,/href="\/beaches\/rincon\/media\/older-target\?captureDate=2024-02-29"/);assert.match(html,/Synthetic photographer/);assert.equal(s.authCalls(),0);});
for(const value of [["2024-02-29","2024-03-01"],["2024-02-29"],"2023-02-29","bad"," "])test(`actual beach page rejects duplicate/invalid GET ${JSON.stringify(value)}`,async()=>{const s=setup({forbidAuth:true});const html=renderToStaticMarkup(await s.load(beachPath).default({params:Promise.resolve({slug:"rincon"}),searchParams:Promise.resolve({captureDate:value})}));assert.match(html,/role="alert"/);assert.match(html,/YYYY-MM-DD|valid capture date/);assert.equal(s.calls.length,0);});
// HERO-69: invalid input is one field error, never a gallery outage.
for(const value of ["2026-02-30","2026-1-5",["2026-11-17","2026-11-18"],["2024-02-29"],[""]," ","bad"])test(`HERO-69 invalid date ${JSON.stringify(value)} renders one field alert without outage or retry`,async()=>{
 const s=setup({forbidAuth:true});
 const html=renderToStaticMarkup(await s.load(beachPath).default({params:Promise.resolve({slug:"rincon"}),searchParams:Promise.resolve({captureDate:value})}));
 assert.equal(s.calls.length,0,"no gallery query for invalid input");
 assert.equal((html.match(/role="alert"/g)??[]).length,1,"exactly one alert");
 assert.match(html,/<p id="capture-date-error" role="alert"[^>]*>Choose one valid capture date in YYYY-MM-DD format\.<\/p>/);
 assert.match(html,/<input id="capture-date"[^>]*aria-invalid="true"[^>]*aria-describedby="capture-date-error"/);
 assert.doesNotMatch(html,/Gallery unavailable|Try again|No public media/);
 assert.match(html,/href="\/beaches\/rincon"[^>]*>Clear date filter<\/a>/);
});
test("HERO-69 a single empty date is the omitted filter",async()=>{
 const render=async(searchParams:any)=>{const s=setup({forbidAuth:true,rows:[row("beach-wide","2025-01-01"),row("older","2024-02-29")]});const html=renderToStaticMarkup(await s.load(beachPath).default({params:Promise.resolve({slug:"rincon"}),searchParams:Promise.resolve(searchParams)}));return {s,html};};
 const empty=await render({captureDate:""}),omitted=await render({});
 assert.equal(empty.html,omitted.html);
 assert.equal(JSON.stringify(empty.s.calls),JSON.stringify(omitted.s.calls));
 assert.ok(!empty.s.calls.some((c:any)=>c[1]==="eq"&&c[2]==="capture_local_date"),"no date predicate");
 assert.doesNotMatch(empty.html,/role="alert"|aria-invalid|Gallery unavailable/);
 assert.match(empty.html,/beach-wide/);assert.match(empty.html,/older/);
});
test("HERO-69 real loader failure keeps outage panel and date-preserving retry",async()=>{
 const s=setup({forbidAuth:true,rows:[],error:true});
 const html=renderToStaticMarkup(await s.load(beachPath).default({params:Promise.resolve({slug:"rincon"}),searchParams:Promise.resolve({captureDate:"2024-02-29"})}));
 assert.match(html,/Gallery unavailable/);
 assert.match(html,/<form action="\/beaches\/rincon" method="get"><input type="hidden" name="captureDate" value="2024-02-29"\/><button type="submit"[^>]*>Try again<\/button><\/form>/);
 assert.doesNotMatch(html,/id="capture-date-error"|aria-invalid/);
});
test("actual beach page omitted date and valid empty/error retain reset and gallery states",async()=>{for(const error of [false,true]){const s=setup({rows:[],error});const html=renderToStaticMarkup(await s.load(beachPath).default({params:Promise.resolve({slug:"rincon"}),searchParams:Promise.resolve({})}));assert.match(html,error?/Gallery unavailable/:/No public media yet/);assert.match(html,/Clear date filter/);assert.ok(!s.calls.some(c=>c[1]==="eq"&&c[2]==="capture_local_date"));}});
test("actual results caller filters before range despite failed private match and links public date browse",async()=>{const s=setup({rows:[...newer(),row("older-target")]});const html=renderToStaticMarkup(await s.load(resultsPath).default({searchParams:Promise.resolve({requestId:REQUEST,status:"match_failed"})}));assert.match(html,/older-target/);assert.match(html,/href="\/beaches\/rincon\?captureDate=2024-02-29"/);assert.match(html,/PRIVATE SECTION UNCHANGED/);assert.ok(s.calls.some(c=>c[0]==="footage_search_requests"&&c[1]==="eq"&&c[2]==="surfer_id"&&c[3]===USER));assert.equal(s.rendered[0].ok,false);});
test("actual results caller retains loader error versus valid empty",async()=>{for(const error of [false,true]){const s=setup({rows:[],error});const html=renderToStaticMarkup(await s.load(resultsPath).default({searchParams:Promise.resolve({requestId:REQUEST})}));assert.match(html,error?/Gallery unavailable/:/No public media for this date/);}});
for(const caller of ["beach","results"]){
 test(`filtered empty copy is date-specific in actual ${caller} caller`,async()=>{
  const s=setup({rows:[row("existing-other-date","2025-01-01")]});
  const tree=caller==="beach"?await s.load(beachPath).default({params:Promise.resolve({slug:"rincon"}),searchParams:Promise.resolve({captureDate:"2024-02-29"})}):await s.load(resultsPath).default({searchParams:Promise.resolve({requestId:REQUEST})});
  const html=renderToStaticMarkup(tree);assert.match(html,/No public media for this date/);assert.match(html,/on 2024-02-29/);assert.doesNotMatch(html,/Nothing approved for .* has been published|No public media yet/);assert.match(html,/Browse all dates for this beach/);
  assert.match(html,/href="\/beaches\/rincon"[^>]*>Show all dates<\/a>/);
 });
 test(`filtered database error stays distinct from empty in actual ${caller} caller`,async()=>{
  const s=setup({rows:[],error:true});
  const tree=caller==="beach"?await s.load(beachPath).default({params:Promise.resolve({slug:"rincon"}),searchParams:Promise.resolve({captureDate:"2024-02-29"})}):await s.load(resultsPath).default({searchParams:Promise.resolve({requestId:REQUEST})});
  const html=renderToStaticMarkup(tree);assert.match(html,/Gallery unavailable/);assert.match(html,/role="alert"/);assert.doesNotMatch(html,/No public media for this date|No public media yet/);
  assert.match(html,/<form action="\/beaches\/rincon" method="get"><input type="hidden" name="captureDate" value="2024-02-29"\/><button type="submit"[^>]*>Try again<\/button><\/form>/);
  assert.doesNotMatch(html,/PRIVATE_BACKEND_ERROR/);
 });
}
test("shared gallery without date preserves beach-wide empty semantics without moderator preapproval",()=>{const s=setup();const html=renderToStaticMarkup(React.createElement(s.load("src/components/public-gallery.tsx").PublicGallery,{beachName:"Synthetic beach",beachSlug:"rincon",result:{ok:true,items:[]}}));assert.match(html,/No public media yet/);assert.match(html,/No photos or videos have been published for Synthetic beach yet/);assert.match(html,/Explore another beach/);assert.match(html,/href="\/beaches"[^>]*>Browse other beaches<\/a>/);assert.doesNotMatch(html,/No public media for this date|moderators approve|Nothing approved/);});
test("actual results caller refuses a foreign request before public or inbox lookup",async()=>{const s=setup({request:{surfer_id:"foreign"}});const html=renderToStaticMarkup(await s.load(resultsPath).default({searchParams:Promise.resolve({requestId:REQUEST})}));assert.match(html,/Search not found/);assert.ok(!s.calls.some(c=>c[0]==="media_public_gallery"));assert.equal(s.rendered.length,0);});
test("stable tie order and offset produce disjoint bounded pages on actual loader",async()=>{const s=setup({rows:[row("c"),row("a"),row("b")]});const load=s.load(galleryPath).listPublicGalleryForBeach;const a=await load("rincon",{captureLocalDate:"2024-02-29",limit:2,offset:0}),b=await load("rincon",{captureLocalDate:"2024-02-29",limit:2,offset:2});assert.deepEqual(Array.from(a.items,(i:any)=>i.id),["a","b"]);assert.deepEqual(Array.from(b.items,(i:any)=>i.id),["c"]);});
test("actual existing detail preserves guest credit/report entry and wrong-beach denial",async()=>{const path="src/app/beaches/[slug]/media/[id]/page.tsx";for(const guest of [true,false]){const s=setup({guest});const html=renderToStaticMarkup(await s.load(path).default({params:Promise.resolve({slug:"rincon",id:TARGET}),searchParams:Promise.resolve({})}));assert.match(html,/Photo credit:/);assert.match(html,/Synthetic photographer/);assert.match(html,guest?/Sign in to report/:/Report content/);assert.match(html,new RegExp(`src="/api/media/${TARGET}/content"`));}const foreign=setup({rows:[row(TARGET,"2024-02-29","trestles")]});await assert.rejects(()=>foreign.load(path).default({params:Promise.resolve({slug:"rincon",id:TARGET}),searchParams:Promise.resolve({})}),/NOT_FOUND/);});
test("actual beach page privacy copy is accurate and keeps privacy limits (copy repair c1)",async()=>{const s=setup({forbidAuth:true});const html=renderToStaticMarkup(await s.load(beachPath).default({params:Promise.resolve({slug:"rincon"}),searchParams:Promise.resolve({})}));assert.match(html,/Privacy on this page/);assert.ok(html.includes("Spot pages show public beach context and published photos and videos."));assert.ok(html.includes("They do not show live user location, private visit evidence, exact session times, or unpublished uploads."));assert.ok(html.includes("Signed-in users can report public media. A report alone does not remove it."));assert.ok(html.includes("Moderator takedown should require a verified policy violation; that enforcement is not yet implemented."));assert.doesNotMatch(html,/chose to publish/);assert.doesNotMatch(html,/removal is reserved for verified policy violations/);assert.doesNotMatch(html,/moderated public media only/);assert.doesNotMatch(html,/Your\s+Footage candidates/);assert.doesNotMatch(html,/Beach\/time overlap alone/);assert.doesNotMatch(html,/open dashboard entry/);assert.match(html,/href="\/photographers"[^>]*>Open Studio entry</);assert.equal(s.authCalls(),0);});
// HERO-68: malformed or truncated public media ids show the same unavailable state as a valid missing id.
const UNAVAILABLE={ok:false,message:"This media is not publicly available."};
const MALFORMED=["not-a-uuid",TARGET.slice(0,-1),TARGET+"0",TARGET.replaceAll("-",""),""," "+TARGET,TARGET+" ","id/one?x#","g0000000-0000-4000-8000-0000000000a1",TARGET+"' OR true","{"+TARGET+"}"];
for(const id of MALFORMED)test(`HERO-68 actual lookup refuses malformed id ${JSON.stringify(id)} before any client`,async()=>{
 for(const error of [false,true]){const s=setup({error});const r=await s.load(galleryPath).getPublicGalleryItem(id);assert.deepEqual({...r},UNAVAILABLE);assert.equal(s.clientCalls(),0,"no client created");assert.equal(s.calls.length,0,"no query issued");}
});
test("HERO-68 actual lookup keeps published, valid missing and genuine backend error results",async()=>{
 const pub=setup();const ok=await pub.load(galleryPath).getPublicGalleryItem(TARGET);assert.equal(ok.ok,true);assert.equal(ok.item.id,TARGET);assert.equal(ok.item.publicUrl,`/api/media/${TARGET}/content`);assert.ok(pub.calls.some(c=>c[1]==="eq"&&c[2]==="id"&&c[3]===TARGET));assert.ok(!JSON.stringify(ok).includes("NEVER-PROJECT"));
 const missing=setup({rows:[]});assert.deepEqual({...await missing.load(galleryPath).getPublicGalleryItem(MISSING)},UNAVAILABLE);assert.equal(missing.clientCalls(),1);
 const failed=setup({error:true});const err=await failed.load(galleryPath).getPublicGalleryItem(TARGET);assert.deepEqual({...err},{ok:false,message:"Media could not be loaded."});assert.ok(!JSON.stringify(err).includes("PRIVATE_BACKEND_ERROR"));
});
for(const id of [TARGET.slice(0,-1),"not-a-uuid"])test(`HERO-68 actual viewer and metadata for malformed ${JSON.stringify(id)} match a valid missing id`,async()=>{
 for(const captureDate of [undefined,"2024-02-29"]){
  const bad=setup({error:true}),missing=setup({rows:[]});
  const render=async(s:any,mediaId:string)=>renderToStaticMarkup(await s.load(detailPath).default({params:Promise.resolve({slug:"rincon",id:mediaId}),searchParams:Promise.resolve({captureDate})}));
  const badHTML=await render(bad,id),missingHTML=await render(missing,MISSING);
  assert.equal(badHTML,missingHTML,"identical unavailable state");assert.match(badHTML,/<h1[^>]*>Media unavailable<\/h1>/);assert.match(badHTML,/This media is not publicly available\./);assert.doesNotMatch(badHTML,/could not be loaded/);
  assert.ok(hrefs(badHTML).includes("/beaches/rincon"+(captureDate?"?captureDate=2024-02-29":"")));
  const meta=await bad.load(detailPath).generateMetadata({params:Promise.resolve({slug:"rincon",id})});assert.equal(meta.title,(await missing.load(detailPath).generateMetadata({params:Promise.resolve({slug:"rincon",id:MISSING})})).title);assert.equal(meta.title,"Media");
  assert.equal(bad.clientCalls(),0);assert.equal(bad.calls.length,0);assert.equal(bad.authCalls(),0);
 }
});
test("HERO-68 actual viewer keeps genuine backend failure feedback, published metadata and slug mismatch",async()=>{
 const failed=setup({error:true});const html=renderToStaticMarkup(await failed.load(detailPath).default({params:Promise.resolve({slug:"rincon",id:TARGET}),searchParams:Promise.resolve({})}));assert.match(html,/Media unavailable/);assert.match(html,/Media could not be loaded\./);
 const pub=setup();assert.equal((await pub.load(detailPath).generateMetadata({params:Promise.resolve({slug:"rincon",id:TARGET})})).title,"Photo · "+pub.load("src/data/beaches.ts").getBeachBySlug("rincon").name);
 const foreign=setup({rows:[row(TARGET,"2024-02-29","trestles")]});await assert.rejects(()=>foreign.load(detailPath).default({params:Promise.resolve({slug:"rincon",id:TARGET}),searchParams:Promise.resolve({})}),/NOT_FOUND/);
});
