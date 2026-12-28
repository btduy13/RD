-- RD Accounting V7: login accounts live on the server and are managed by hand
-- from the Supabase dashboard (contract: docs/central-accounts-spec.md, owner's
-- guide: docs/quan-ly-tai-khoan-supabase.md).
--
--   * Table rd_accounts: one row per person. Only the dashboard / SQL editor can
--     read or edit it; the public API roles have no access to the table.
--   * Type a plain password into `new_password`: a trigger stores its bcrypt hash
--     in `password_hash` and blanks `new_password`.
--   * rd_account_login: staff (rows without email), callable with the public key.
--   * rd_account_session: the admin, after signing in with Supabase
--     Authentication; the row is matched by email.
--
-- Run order: V3 must be applied first (it creates rd_workspaces). V6 is optional
-- and may be installed before or after this file: when its workspace secret check
-- exists, both RPCs enforce it. Safe to run again.
begin;

create extension if not exists pgcrypto with schema extensions;

-- Stop here, changing nothing, if pgcrypto is installed in another schema:
-- otherwise every login would fail.
do $$
begin
  perform extensions.crypt('x', extensions.gen_salt('bf'));
end;
$$;

create table if not exists public.rd_accounts (
  workspace_id uuid not null default '00000000-0000-4000-8000-000000000001'
    references public.rd_workspaces(id) on delete cascade,
  username text not null,
  name text not null default '',
  role text not null default 'accountant',
  email text,
  password_hash text,
  new_password text,
  no_password boolean not null default false,
  disabled boolean not null default false,
  failed_count integer not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now(),
  -- The Table Editor only edits tables that have a primary key.
  primary key (workspace_id, username),
  constraint rd_accounts_username_required check (username <> ''),
  -- The app sends any login name containing '@' to Supabase Authentication.
  constraint rd_accounts_staff_username_no_at check (role = 'admin' or position('@' in username) = 0),
  constraint rd_accounts_role_valid check (role in ('admin', 'accountant')),
  constraint rd_accounts_email_admin_only check ((role = 'admin') = (email is not null)),
  constraint rd_accounts_no_password_staff_only check (not no_password or (role <> 'admin' and email is null)),
  -- Catches a plain password typed into password_hash instead of new_password.
  constraint rd_accounts_password_hash_is_bcrypt
    check (password_hash is null or password_hash ~ '^\$2[abxy]\$[0-9]{2}\$[./A-Za-z0-9]{53}$')
);
create unique index if not exists rd_accounts_username_key
  on public.rd_accounts (workspace_id, lower(username));
create unique index if not exists rd_accounts_email_key
  on public.rd_accounts (workspace_id, lower(email)) where email is not null;

alter table public.rd_accounts enable row level security;
revoke all on public.rd_accounts from public, anon, authenticated;

create or replace function public.rd_accounts_before_write()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.username := btrim(new.username);
  -- The Table Editor may send '' for a field left blank.
  new.email := nullif(btrim(new.email), '');

  if new.new_password <> '' then
    if length(new.new_password) < 6 then
      raise exception 'RD_ACCOUNT_PASSWORD_TOO_SHORT: mật khẩu phải có ít nhất 6 ký tự';
    end if;
    new.password_hash := extensions.crypt(new.new_password, extensions.gen_salt('bf'));
    new.no_password := false;
    new.failed_count := 0;
    new.locked_until := null;
  elsif new.no_password then
    new.password_hash := null;
  end if;

  new.new_password := null;
  new.updated_at := now();
  return new;
end;
$$;
revoke execute on function public.rd_accounts_before_write() from public, anon, authenticated;

drop trigger if exists rd_accounts_before_write on public.rd_accounts;
create trigger rd_accounts_before_write
  before insert or update on public.rd_accounts
  for each row execute function public.rd_accounts_before_write();

-- A refused login must commit its failed_count, and RAISE would roll it back.
-- So the refusal is returned with HTTP status 400 and the same JSON body that
-- PostgREST builds for RAISE EXCEPTION: supabase-js reports both identically, as
-- error.message = 'RD_ACCOUNT_INVALID' and error.code = 'P0001'. Called from the
-- SQL editor, a refusal is therefore a returned row, not an error.
create or replace function public.rd_account_login(
  p_workspace_id uuid,
  p_username text,
  p_password text default null,
  p_workspace_secret text default null
)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_account public.rd_accounts%rowtype;
  v_ok boolean;
  v_error text;
begin
  if to_regprocedure('public.rd_assert_workspace_secret(uuid,text)') is not null then
    execute 'select public.rd_assert_workspace_secret($1, $2)' using p_workspace_id, p_workspace_secret;
  end if;

  -- FOR UPDATE makes parallel guesses queue up, so each one is counted. It also
  -- makes GET /rpc calls (read-only transactions) fail before any password check.
  select * into v_account
  from public.rd_accounts a
  where a.workspace_id = p_workspace_id
    and lower(a.username) = lower(btrim(p_username))
    and a.email is null
  for update;

  if v_account.locked_until > clock_timestamp() then
    v_error := 'RD_ACCOUNT_LOCKED';
  else
    -- Always hash once, even for an unknown name, so timing does not reveal
    -- which names exist. The result is null when there is no password_hash.
    v_ok := extensions.crypt(
      coalesce(p_password, ''),
      coalesce(v_account.password_hash, extensions.gen_salt('bf'))
    ) = v_account.password_hash;
    v_ok := (coalesce(v_ok, false) or coalesce(v_account.no_password, false))
      and not coalesce(v_account.disabled, true);

    if v_ok then
      if v_account.failed_count <> 0 or v_account.locked_until is not null then
        update public.rd_accounts a
        set failed_count = 0, locked_until = null
        where a.workspace_id = v_account.workspace_id and a.username = v_account.username;
      end if;
      return jsonb_build_object(
        'username', v_account.username,
        'name', v_account.name,
        'role', v_account.role,
        'no_password', v_account.no_password
      );
    end if;

    -- The 5th consecutive failure locks for 5 minutes and restarts the count.
    -- Disabled accounts are counted too, so they look like a wrong password.
    update public.rd_accounts a
    set failed_count = case when a.failed_count >= 4 then 0 else a.failed_count + 1 end,
        locked_until = case when a.failed_count >= 4 then clock_timestamp() + interval '5 minutes' end
    where a.workspace_id = v_account.workspace_id and a.username = v_account.username;
    v_error := 'RD_ACCOUNT_INVALID';
  end if;

  perform set_config('response.status', '400', true);
  return jsonb_build_object('code', 'P0001', 'message', v_error, 'details', null, 'hint', null);
end;
$$;

create or replace function public.rd_account_session(
  p_workspace_id uuid,
  p_workspace_secret text default null
)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_account public.rd_accounts%rowtype;
begin
  if to_regprocedure('public.rd_assert_workspace_secret(uuid,text)') is not null then
    execute 'select public.rd_assert_workspace_secret($1, $2)' using p_workspace_id, p_workspace_secret;
  end if;

  select * into v_account
  from public.rd_accounts a
  where a.workspace_id = p_workspace_id
    and a.role = 'admin'
    and lower(a.email) = lower(auth.email())
    and not a.disabled;
  if not found then
    raise exception 'RD_ACCOUNT_INVALID';
  end if;

  return jsonb_build_object(
    'username', v_account.username,
    'name', v_account.name,
    'role', v_account.role,
    'no_password', v_account.no_password
  );
end;
$$;

-- Supabase grants EXECUTE on new functions to anon and authenticated directly,
-- so revoking from public alone would leave rd_account_session open to anon.
revoke execute on function public.rd_account_login(uuid, text, text, text) from public, anon, authenticated;
revoke execute on function public.rd_account_session(uuid, text) from public, anon, authenticated;
grant execute on function public.rd_account_login(uuid, text, text, text) to anon, authenticated;
grant execute on function public.rd_account_session(uuid, text) to authenticated;

notify pgrst, 'reload schema';
commit;
