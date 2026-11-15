# NOT RUN. PostgreSQL isolationtester input; NOT a psql script or an offline model.
# Execute only in a fresh, explicitly admitted disposable DB with exact candidate,
# seeded public beaches and synthetic auth/Storage schemas. One permutation only;
# setup commits synthetic fixtures. Whole registered DB disposal is required after
# execution, separately authorized. Never connect this fixture to shared/real data.
setup
{
 SELECT set_config('request.jwt.claim.sub','',false),set_config('request.jwt.claim.role','',false),set_config('request.jwt.claims','{}',false);
 DO $$ BEGIN IF NOT public.is_trusted_reviewer() THEN RAISE EXCEPTION 'genuine test owner required'; END IF; END $$;
 INSERT INTO auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at) VALUES
 ('f4040000-0000-4000-8000-000000000001','authenticated','authenticated','f404-owner@example.test','{}','{}',now(),now()),
 ('f4040000-0000-4000-8000-000000000002','authenticated','authenticated','f404-other@example.test','{}','{}',now(),now());
 INSERT INTO public.user_roles(user_id,role) VALUES('f4040000-0000-4000-8000-000000000001','photographer'),('f4040000-0000-4000-8000-000000000002','photographer') ON CONFLICT DO NOTHING;
 INSERT INTO public.surf_drops(id,photographer_id,beach_id,title,capture_start_at,capture_end_at,capture_local_date,status)
 SELECT v.id,v.owner,b.id,'isolation fixture','2026-11-11 09:00'::timestamp AT TIME ZONE b.timezone,'2026-11-11 11:00'::timestamp AT TIME ZONE b.timezone,'2026-11-11','ready'
 FROM (VALUES('f4040000-0000-4000-8000-000000000010'::uuid,'f4040000-0000-4000-8000-000000000001'::uuid),('f4040000-0000-4000-8000-000000000011'::uuid,'f4040000-0000-4000-8000-000000000002'::uuid))v(id,owner)
 CROSS JOIN (SELECT id,timezone FROM public.beaches WHERE is_public ORDER BY id LIMIT 1)b;
 INSERT INTO storage.objects(id,bucket_id,name,owner,owner_id,metadata) VALUES
 ('f4040000-0000-4000-8000-000000000030','media-private','f4040000-0000-4000-8000-000000000001/isolation-a.jpg','f4040000-0000-4000-8000-000000000001','f4040000-0000-4000-8000-000000000001','{"size":1024,"mimetype":"image/jpeg"}'),
 ('f4040000-0000-4000-8000-000000000031','media-private','f4040000-0000-4000-8000-000000000001/isolation-b.jpg','f4040000-0000-4000-8000-000000000001','f4040000-0000-4000-8000-000000000001','{"size":1024,"mimetype":"image/jpeg"}');
 INSERT INTO public.media_assets(id,photographer_id,beach_id,surf_drop_id,media_type,storage_bucket,storage_path,visibility,moderation_status,status,capture_taken_at,capture_local_date,declared_byte_size,content_type)
 SELECT v.id,'f4040000-0000-4000-8000-000000000001',b.id,v.parent,'photo','media-private','f4040000-0000-4000-8000-000000000001/'||v.path,'private','pending','ready','2026-11-11 09:30'::timestamp AT TIME ZONE b.timezone,'2026-11-11',1024,'image/jpeg'
 FROM (VALUES('f4040000-0000-4000-8000-000000000020'::uuid,NULL::uuid,'isolation-a.jpg'),('f4040000-0000-4000-8000-000000000021'::uuid,'f4040000-0000-4000-8000-000000000010'::uuid,'isolation-b.jpg'))v(id,parent,path)
 CROSS JOIN (SELECT id,timezone FROM public.beaches WHERE is_public ORDER BY id LIMIT 1)b;
 DO $$ BEGIN IF (SELECT count(*) FROM public.media_assets WHERE id IN ('f4040000-0000-4000-8000-000000000020','f4040000-0000-4000-8000-000000000021'))<>2 THEN RAISE EXCEPTION 'nonempty fixture control missing'; END IF; END $$;
}

session "publisher"
step "p_begin" { BEGIN; SET LOCAL statement_timeout='10s'; SELECT set_config('request.jwt.claim.sub','f4040000-0000-4000-8000-000000000001',true),set_config('request.jwt.claim.role','authenticated',true),set_config('request.jwt.claims','{"sub":"f4040000-0000-4000-8000-000000000001","role":"authenticated"}',true); SET LOCAL ROLE authenticated; }
# Actual production RPC pauses on the object row after taking its media fence.
step "p_publish" { SELECT public.publish_owned_media('f4040000-0000-4000-8000-000000000020'); }
step "p_positive" { DO $$ BEGIN IF NOT public.public_media_eligible('f4040000-0000-4000-8000-000000000020') OR (SELECT surf_drop_id IS NOT NULL FROM public.media_assets WHERE id='f4040000-0000-4000-8000-000000000020') THEN RAISE EXCEPTION 'publication snapshot changed'; END IF; END $$; COMMIT; }
step "p_begin_again" { BEGIN; SET LOCAL statement_timeout='10s'; SELECT set_config('request.jwt.claim.sub','f4040000-0000-4000-8000-000000000001',true),set_config('request.jwt.claim.role','authenticated',true),set_config('request.jwt.claims','{"sub":"f4040000-0000-4000-8000-000000000001","role":"authenticated"}',true); SET LOCAL ROLE authenticated; }
step "p_conflict" {
 DO $$ DECLARE denied boolean:=false; BEGIN
  BEGIN PERFORM public.publish_owned_media('f4040000-0000-4000-8000-000000000021'); EXCEPTION WHEN lock_not_available THEN denied:=true; END;
  IF NOT denied THEN RAISE EXCEPTION 'publication waited/accepted pre-existing non-key media writer'; END IF;
  IF EXISTS(SELECT 1 FROM public.owner_media_publications WHERE media_id='f4040000-0000-4000-8000-000000000021') OR EXISTS(SELECT 1 FROM public.surf_drops WHERE id='f4040000-0000-4000-8000-000000000010' AND capture_locked_at IS NOT NULL) THEN RAISE EXCEPTION 'failed publication left writes'; END IF;
 END $$;
}
step "p_end" { DO $$ BEGIN IF EXISTS(SELECT 1 FROM public.media_assets WHERE id='f4040000-0000-4000-8000-000000000021' AND visibility<>'private') OR EXISTS(SELECT 1 FROM public.surf_drops WHERE id='f4040000-0000-4000-8000-000000000010' AND capture_locked_at IS NOT NULL) THEN RAISE EXCEPTION 'reverse-writer rollback left changes'; END IF; END $$; ROLLBACK; }

session "trusted_writer"
step "t_barrier" { BEGIN; SET LOCAL statement_timeout='10s'; SELECT set_config('request.jwt.claim.sub','',true),set_config('request.jwt.claim.role','',true),set_config('request.jwt.claims','{}',true); SELECT id FROM storage.objects WHERE id='f4040000-0000-4000-8000-000000000030' FOR UPDATE; }
step "t_attachment_conflict" {
 SET LOCAL lock_timeout='100ms';
 DO $$ DECLARE denied boolean:=false; BEGIN
  IF NOT public.is_trusted_reviewer() THEN RAISE EXCEPTION 'trusted writer control missing'; END IF;
  BEGIN UPDATE public.media_assets SET surf_drop_id='f4040000-0000-4000-8000-000000000011' WHERE id='f4040000-0000-4000-8000-000000000020'; EXCEPTION WHEN lock_not_available THEN denied:=true; END;
  IF NOT denied THEN RAISE EXCEPTION 'F4: trusted non-key attachment edit crossed validated snapshot'; END IF;
 END $$;
}
step "t_release" { ROLLBACK; }
step "t_media_first" { BEGIN; SET LOCAL lock_timeout='500ms'; SELECT id FROM public.media_assets WHERE id='f4040000-0000-4000-8000-000000000021' FOR NO KEY UPDATE; }
# After publisher NOWAIT failure its parent lock must be released; this actual
# legacy marker update needs that parent and must succeed, then fully roll back.
step "t_reverse_positive" { UPDATE public.media_assets SET visibility='public' WHERE id='f4040000-0000-4000-8000-000000000021'; ROLLBACK; }

permutation "t_barrier" "p_begin" "p_publish" "t_attachment_conflict" "t_release" "p_positive" "t_media_first" "p_begin_again" "p_conflict" "t_reverse_positive" "p_end"
