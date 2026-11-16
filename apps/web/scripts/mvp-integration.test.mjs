import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve,dirname} from 'node:path';
import vm from 'node:vm';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
const require=createRequire(import.meta.url),ts=require('typescript');
const root=new URL('../',import.meta.url);
const read=file=>readFileSync(new URL(file,root),'utf8');
const suites=['owner-publication.test.mjs','owner-publication-correction.test.mjs','owner-publication-correction2.test.mjs','media-range.test.mjs','public-gallery-date.test.mts','claims-retirement.test.mts','claims-navigation-retirement.test.mts','mvp-integration.test.mjs'];
const retired=['test:beachhero-rankings','test:identity-claims','test:identity-claims-http','test:identity-claims-browser'];
function actual(file){
 const cache=new Map();
 function load(filename){
  if(cache.has(filename))return cache.get(filename);
  const mod={exports:{}};cache.set(filename,mod.exports);
  const localRequire=name=>{
   if(name.startsWith('react'))return require(name);
   if(name==='next/link')return {__esModule:true,default:'a'};
   if(name==='server-only')return {};
   if(name==='@/lib/supabase/server'||name==='@/lib/supabase/admin')return {createClient(){throw Error('unexpected data acquisition')},createAdminClient(){throw Error('unexpected privileged acquisition')}};
   if(name.startsWith('@/')||name.startsWith('.')){const base=name.startsWith('@/')?resolve('src',name.slice(2)):resolve(dirname(filename),name);const target=[base,base+'.ts',base+'.tsx'].find(f=>existsSync(f));assert.ok(target,'missing actual source');return load(target)}
   throw Error('Unapproved integration dependency: '+name);
  };
  const compiled=ts.transpileModule(readFileSync(filename,'utf8'),{fileName:filename,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
  vm.runInNewContext(compiled,{module:mod,exports:mod.exports,require:localRequire,Response,Request,Headers,URL,URLSearchParams,console},{filename,timeout:1000});cache.set(filename,mod.exports);return mod.exports;
 }
 return load(resolve(file));
}
test('composition registers all intended suites and removes obsolete success aliases',()=>{
 const scripts=JSON.parse(read('package.json')).scripts;
 for(const file of suites)assert.equal(scripts.smoke.split(/\s+/).filter(arg=>arg==='scripts/'+file).length,1,file);
 for(const key of retired)assert.equal(scripts[key],undefined,key);
 assert.match(scripts['test:owner-publication'],/media-range\.test\.mjs/);
 assert.match(scripts.smoke,/--experimental-vm-modules/);
});
for(const date of [undefined,'2026-11-11'])test('actual gallery publication copy preserves '+(date?'date-scoped':'beach-wide')+' empty state',()=>{
 const Gallery=actual('src/components/public-gallery.tsx').PublicGallery;
 const html=renderToStaticMarkup(React.createElement(Gallery,{beachName:'Synthetic beach',beachSlug:'rincon',captureLocalDate:date,result:{ok:true,items:[]}}));
 assert.match(html,/published/i);assert.doesNotMatch(html,/moderated|approved public|moderators approve|Nothing approved/i);
 assert.doesNotMatch(html,/Private match candidates|unpublished uploads|Your Footage/i);
 assert.doesNotMatch(html,/href="\/app\/footage|<img|<video/,"empty public gallery exposes no private preview or media");
 assert.match(html,date?/href="\/beaches\/rincon"[^>]*>Show all dates</:/href="\/beaches"[^>]*>Browse other beaches</);
 assert.match(html,date?/No public media for this date/:/No public media yet/);
 if(date){assert.match(html,/on 2026-11-11/);assert.match(html,/Browse all dates for this beach/)}
 const error=renderToStaticMarkup(React.createElement(Gallery,{beachName:'Synthetic beach',beachSlug:'rincon',captureLocalDate:date,result:{ok:false,items:[],message:'Safe unavailable'}}));
 assert.match(error,/Gallery unavailable/);assert.doesNotMatch(error,/No public media for this date|No public media yet/);
 assert.match(error,/<form action="\/beaches\/rincon" method="get">/);
 assert.match(error,/<button type="submit"[^>]*>Try again<\/button>/);
 if(date)assert.match(error,/<input type="hidden" name="captureDate" value="2026-11-11"\/>/);
 else assert.doesNotMatch(error,/name="captureDate"/);
});
test('detail copy is published not preapproved and retains report/credit/local media controls',()=>{
 const detail=read('src/app/beaches/[slug]/media/[id]/page.tsx');
 assert.match(detail,/Published public/);assert.doesNotMatch(detail,/Approved public|Moderated public/);
 for(const token of ['MediaReportForm','photographerDisplayName','Sign in to report','Report content','item.publicUrl','item.beachSlug !== slug'])assert.ok(detail.includes(token),token);
 assert.doesNotMatch(detail,/createSignedUrl|getPublicUrl|requestIdentityClaim/);
});
test('actual identity tombstones and stale actions remain fail closed without data dependencies',async()=>{
 const route=actual('src/app/api/claims/[id]/content/route.ts');
 for(const method of ['GET','HEAD']){const response=await route[method]();assert.equal(response.status,410);assert.equal((await response.arrayBuffer()).byteLength,0);assert.match(response.headers.get('Cache-Control'),/no-store/)}
 const actions=actual('src/app/actions/identity-claims.ts');
 const hostile=new Proxy({},{get(){throw Error('stale input inspected')}});
 for(const method of ['requestIdentityClaimAction','transitionIdentityClaimAction']){const result=await actions[method](null,hostile);assert.equal(result.ok,false);assert.match(result.message,/retired/i)}
});
test('actual photographer entry copy: truthful publication/withdrawal/takedown limits, one account, optional time (copy repair c1)',()=>{
 const Page=actual('src/app/photographers/page.tsx').default;
 const html=renderToStaticMarkup(React.createElement(Page));
 for(const text of [
  'Media starts private; choose Publish to share your uploads publicly.',
  'Owner-controlled publication is the intended rule; legacy publication paths still need enforcement updates.',
  'You can withdraw publications made through Studio; full media removal is not yet available.',
  'Signed-in users can report public media. A report alone does not remove it.',
  'Moderator takedown should require a verified policy violation; that enforcement is not yet implemented.',
  'Email-code sign-in with one account (no role choice)',
  'Manually entered capture beach and date (time optional), separate from upload time',
 ])assert.ok(html.includes(text),text);
 assert.doesNotMatch(html,/never becomes public unless you publish/);assert.doesNotMatch(html,/only show media you choose to publish/);
 assert.doesNotMatch(html,/removal is reserved for verified policy violations/);
 assert.doesNotMatch(html,/moderated, approved publishes/);assert.doesNotMatch(html,/photographer role onboarding/);
 assert.doesNotMatch(html,/Your Footage candidates/);assert.doesNotMatch(html,/beach\/time overlap alone/);
 assert.match(html,/not a public production launch/);assert.match(html,/href="\/sign-in\?next=\/studio"/);assert.match(html,/Browse beaches/);
});
