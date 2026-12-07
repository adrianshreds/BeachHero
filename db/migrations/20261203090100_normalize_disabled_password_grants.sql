-- Reject through GoTrue's password-verification decision so its status,
-- machine code and message match an ordinary incorrect password.
create function public.beachhero_password_verification(event jsonb)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if (event->>'valid')::boolean is true
     and not beachhero_private.password_login_is_enabled((event->>'user_id')::uuid) then
    return jsonb_build_object(
      'decision', 'reject',
      'message', 'Invalid login credentials',
      'should_logout_user', false
    );
  end if;
  return jsonb_build_object('decision', 'continue');
end;
$$;

revoke all on function public.beachhero_password_verification(jsonb) from public, anon, authenticated;
grant execute on function public.beachhero_password_verification(jsonb) to supabase_auth_admin;

-- Keep the token-level check for legacy refreshes and as a fallback if the
-- password hook is unavailable. Its JSON error cannot set the Auth error code.
create or replace function public.beachhero_access_token(event jsonb)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_method text := event->>'authentication_method';
  v_amr jsonb := event->'claims'->'amr';
begin
  if (v_method = 'password' or (
        v_method = 'token_refresh' and v_amr @> '[{"method":"password"}]'::jsonb
        and not (v_amr @> '[{"method":"otp"}]'::jsonb or v_amr @> '[{"method":"magiclink"}]'::jsonb)
      )) and not beachhero_private.password_login_is_enabled((event->>'user_id')::uuid) then
    return jsonb_build_object('error', jsonb_build_object('http_code', 400, 'message', 'Invalid login credentials'));
  end if;
  return jsonb_build_object('claims', event->'claims');
end;
$$;
