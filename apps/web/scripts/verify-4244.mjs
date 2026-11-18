import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { createServerClient } from '@supabase/ssr';

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
assert.equal(url,'http://127.0.0.1:54321');
const admin = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY);
const claim = process.env.CLAIM_ID;
const session = process.env.SESSION_ID;
const routes = {
  surfer: [['/app','Find your footage','/app/footage'],['/app/footage','Your Footage'],['/app/claims',null],[`/app/claims/${claim}`,null],['/app/sessions','Sessions unavailable'],['/app/sessions/new','Sessions unavailable'],[`/app/sessions/${session}`,'Sessions unavailable'],['/rankings','Rankings unavailable'],['/rankings/surfhero','Rankings unavailable'],['/rankings/beachhero','BeachHero rankings unavailable']],
  photographer: [['/studio','BeachHero studio','/studio/upload'],['/studio/claims',null],[`/studio/claims/${claim}`,null]],
  moderator: [['/mod','Moderation','/mod/reports'],['/mod/reports','Reports'],['/mod/disputes',null],[`/mod/disputes/${claim}`,null],['/mod/sessions','Sessions unavailable'],[`/mod/sessions/${session}`,'Sessions unavailable']]
};
for (const [role, paths] of Object.entries(routes)) {
  const email = role+'@example.test';
  if (process.argv[2]==='seed') {
    const {error}=await admin.auth.admin.createUser({email,password:randomUUID(),email_confirm:true});
    assert.ifError(error);
    continue;
  }
  const cookies=new Map();
  const client=createServerClient(url,process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,{cookies:{
    getAll:()=>Array.from(cookies,([name,value])=>({name,value})),
    setAll:entries=>entries.forEach(({name,value})=>cookies.set(name,value))
  }});
  const token=await admin.auth.admin.generateLink({type:'magiclink',email});
  assert.ifError(token.error);
  const login=await client.auth.verifyOtp({type:'email',token_hash:token.data.properties.hashed_token});
  assert.ifError(login.error);
  assert.equal(login.data.user.email,email);
  if(role==='surfer') {
    for(const table of ['identity_claims','identity_claim_events','beachhero_connection_ledger']) {
      const res=await client.from(table).select('*').limit(1);
      assert.equal(res.error?.code,'42501',table);
    }
  }
  for(const [path,heading,link] of paths) {
    const res=await fetch('http://127.0.0.1:3000'+path,{redirect:'manual',headers:{cookie:Array.from(cookies,([k,v])=>k+'='+v).join('; ')}});
    const body=await res.text();
    if(heading) {
      assert.equal(res.status,200,path);
      assert.ok(body.toLowerCase().includes(heading.toLowerCase()),path+' expected '+heading);
    } else {
      assert.ok(res.status===404 || (res.status===200 && body.includes('NEXT_HTTP_ERROR_FALLBACK;404')),path+' expected a retired route');
    }
    if(link) assert.ok(body.includes('href="'+link+'"'),path+' positive navigation control');
    assert.doesNotMatch(body,/<a\b[^>]*\bhref="\/(?:app\/(?:claims|sessions)|studio\/claims|mod\/(?:disputes|sessions)|rankings)(?:[/?#"])/i,path);
    assert.doesNotMatch(body,/Synthetic historical audit marker|Independent recognition for HERO-18 ranking fixture|Synthetic historical archive/i,path);
    console.log('PASS',role,path.replace(claim,'{claim}').replace(session,'{session}'),res.status);
  }
}
