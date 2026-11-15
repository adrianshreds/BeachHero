import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const root=new URL('../../../',import.meta.url);
const sql=readFileSync(new URL('supabase/migrations/20261111140000_owner_publication.sql',root),'utf8').replace(/--[^\n]*/g,'');
const publish=sql.slice(sql.indexOf('create function public.publish_owned_media'),sql.indexOf('create function public.withdraw_owned'));
test('F4 source fence excludes non-key writers and fails fast after parent lock',()=>{
 assert.match(publish,/for share nowait\s*;/i);
 assert.doesNotMatch(publish,/for key share/i);
 assert.ok(publish.indexOf('for no key update')<publish.indexOf('for share nowait'));
 assert.ok(publish.indexOf('for share nowait')<publish.indexOf('insert into public.owner_media_publications'));
});
test('F5 source downscope exception requires unchanged provenance and non-expansion',()=>{
 const marker=sql.slice(sql.indexOf('create or replace function public.media_assets_mark_drop_capture_locked'));
 assert.match(marker,/tg_op='UPDATE'/);
 for(const column of ['surf_drop_id','photographer_id','beach_id','capture_taken_at','capture_local_date','storage_path','storage_bucket'])assert.match(marker,new RegExp('new\\.'+column+' is not distinct from old\\.'+column));
 assert.match(marker,/old\.visibility='public' or new\.visibility='private'/);
 assert.match(marker,/old\.moderation_status='approved'/);
 assert.ok(marker.indexOf("tg_op='UPDATE'")<marker.indexOf('update public.surf_drops'));
});
for(const command of ['test:owner-publication','smoke'])test('F6 registered '+command+' retains original and both correction suites',()=>{
 const script=JSON.parse(readFileSync(new URL('apps/web/package.json',root),'utf8')).scripts[command];
 for(const file of ['owner-publication.test.mjs','owner-publication-correction.test.mjs','owner-publication-correction2.test.mjs'])assert.equal(script.split(/\s+/).filter(arg=>arg==='scripts/'+file).length,1);
 assert.match(script,/^node .*--test /);
});
