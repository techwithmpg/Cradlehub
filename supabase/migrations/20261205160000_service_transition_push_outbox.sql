-- Controlled Minimal Release: Service Transition Notifications & Durable Web Push Outbox
-- Extracted strictly from 20261104002009_priced_service_continuation_and_transition_delivery.sql (lines 471-689)
-- WITHOUT retiring extend_booking_service_session or installing unapproved continuation pricing tables.
-- Prerequisites: 20261205120000_operational_sync_stabilization.sql applied first.

begin;

create table if not exists public.service_transition_notification_cutover (
  singleton boolean primary key default true check (singleton),
  installed_at timestamptz not null default clock_timestamp()
);
insert into public.service_transition_notification_cutover(singleton)
values (true)
on conflict (singleton) do nothing;
alter table public.service_transition_notification_cutover enable row level security;
revoke all on public.service_transition_notification_cutover
  from public, anon, authenticated;
grant select on public.service_transition_notification_cutover to service_role;

create or replace function public.record_service_transition_notifications()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_transition text;
  v_at timestamptz;
  v_title text;
  v_actor uuid;
  v_guest text;
  v_service text;
  v_event_id text;
  v_body text;
  v_metadata jsonb;
  v_cutover timestamptz;
begin
  if new.session_started_at is distinct from old.session_started_at
    and old.session_started_at is null and new.session_started_at is not null
    and new.status = 'in_progress' and new.booking_progress_status = 'session_started' then
    v_transition := 'started';
    v_at := new.session_started_at;
    v_title := 'Service Started';
    v_actor := new.session_started_by;
  elsif new.session_completed_at is distinct from old.session_completed_at
    and old.session_completed_at is null and new.session_completed_at is not null
    and new.status = 'completed' and new.booking_progress_status = 'completed'
    and new.session_completion_source is distinct from 'auto_due' then
    v_transition := 'completed';
    v_at := new.session_completed_at;
    v_title := 'Service Completed';
    v_actor := new.session_completed_by;
  else
    return new;
  end if;

  select installed_at into v_cutover from public.service_transition_notification_cutover
    where singleton;
  if v_cutover is null then
    raise exception 'SERVICE_TRANSITION_NOTIFICATION_CUTOVER_MISSING'
      using errcode = 'P0001';
  end if;
  if v_at < v_cutover then
    return new;
  end if;

  select coalesce(nullif(btrim(a.display_name), ''), nullif(btrim(c.full_name), ''), 'Guest'),
    coalesce(nullif(btrim(s.name), ''), 'Service')
  into v_guest, v_service
  from public.bookings b
  left join public.booking_attendees a on a.id = b.attendee_id
  left join public.customers c on c.id = b.customer_id
  left join public.services s on s.id = b.service_id
  where b.id = new.id;

  v_event_id := 'service_' || v_transition || ':' || new.id::text || ':' ||
    to_char(v_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_body := v_guest || ' — ' || v_service || ' · ' ||
    case when v_transition = 'started' then 'Started' else 'Completed' end ||
    ' at ' || to_char(v_at at time zone 'Asia/Manila', 'HH12:MI AM');
  v_metadata := jsonb_build_object(
    'service_transition', v_transition,
    'service_transition_event_id', v_event_id,
    'service_transition_at', v_at,
    'service_completion_source', new.session_completion_source
  );

  insert into public.workspace_notifications
    (branch_id, target_workspace, actor_staff_id, type, title, body,
     entity_type, entity_id, action_href, priority, status, requires_action,
     dedupe_key, metadata)
  values
    (new.branch_id, 'crm', v_actor, 'booking_status_changed', v_title, v_body,
      'booking', new.id, '/crm/bookings', 'normal', 'unread', false,
      v_event_id || ':crm:' || new.branch_id::text, v_metadata),
    (new.branch_id, 'manager', v_actor, 'booking_status_changed', v_title, v_body,
      'booking', new.id, '/manager/bookings', 'normal', 'unread', false,
      v_event_id || ':manager:' || new.branch_id::text, v_metadata)
  on conflict do nothing;

  if new.staff_id is not null then
    insert into public.workspace_notifications
      (branch_id, target_workspace, recipient_staff_id, actor_staff_id,
       type, title, body, entity_type, entity_id, action_href, priority,
       status, requires_action, dedupe_key, metadata)
    values (new.branch_id, 'staff', new.staff_id, v_actor,
      'booking_status_changed', v_title, v_body, 'booking', new.id,
      '/staff-portal/today', 'normal', 'unread', false,
      v_event_id || ':staff:' || new.staff_id::text, v_metadata)
    on conflict do nothing;
  end if;
  return new;
end $$;
revoke all on function public.record_service_transition_notifications()
  from public, anon, authenticated;
drop trigger if exists trg_record_service_transition_notifications on public.bookings;
create trigger trg_record_service_transition_notifications
  after update of session_started_at, session_completed_at on public.bookings
  for each row execute function public.record_service_transition_notifications();

create table if not exists public.service_transition_push_outbox (
  notification_id uuid primary key references public.workspace_notifications(id) on delete cascade,
  delivered_subscription_ids uuid[] not null default '{}',
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  lease_token uuid,
  lease_until timestamptz,
  completed_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  constraint service_transition_push_outbox_lease_pair_check
    check ((lease_token is null) = (lease_until is null))
);
create index if not exists service_transition_push_outbox_due_idx
  on public.service_transition_push_outbox(next_attempt_at, created_at)
  where completed_at is null;
alter table public.service_transition_push_outbox enable row level security;
revoke all on public.service_transition_push_outbox from public, anon, authenticated;
grant select, insert, update on public.service_transition_push_outbox to service_role;

create or replace function public.enqueue_service_transition_push()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_cutover timestamptz;
  v_event_at timestamptz;
begin
  if new.metadata->>'service_transition_event_id' is null then
    return new;
  end if;
  select installed_at into v_cutover
  from public.service_transition_notification_cutover where singleton;
  v_event_at := nullif(new.metadata->>'service_transition_at', '')::timestamptz;
  if v_cutover is null or v_event_at is null or v_event_at < v_cutover then
    return new;
  end if;
  insert into public.service_transition_push_outbox(notification_id) values (new.id)
    on conflict (notification_id) do nothing;
  return new;
end $$;
revoke all on function public.enqueue_service_transition_push()
  from public, anon, authenticated;
drop trigger if exists trg_enqueue_service_transition_push on public.workspace_notifications;
create trigger trg_enqueue_service_transition_push
  after insert on public.workspace_notifications
  for each row execute function public.enqueue_service_transition_push();

create or replace function public.claim_service_transition_push_jobs(
  p_limit integer default 20, p_event_id text default null
)
returns table(notification_id uuid, delivered_subscription_ids uuid[], lease_token uuid)
language plpgsql security definer set search_path = '' as $$
begin
  if p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'SERVICE_TRANSITION_PUSH_LIMIT_INVALID' using errcode = '22023';
  end if;
  return query
  with due as (
    select o.notification_id from public.service_transition_push_outbox o
    join public.workspace_notifications n on n.id = o.notification_id
    where o.completed_at is null and o.next_attempt_at <= now()
      and o.attempts < 20
      and o.created_at >= now() - interval '24 hours'
      and (o.lease_until is null or o.lease_until < now())
      and (p_event_id is null or n.metadata->>'service_transition_event_id' = p_event_id)
    order by o.next_attempt_at, o.created_at
    for update skip locked limit p_limit
  )
  update public.service_transition_push_outbox o
  set lease_token = gen_random_uuid(), lease_until = now() + interval '2 minutes',
      attempts = o.attempts + 1
  from due where o.notification_id = due.notification_id
  returning o.notification_id, o.delivered_subscription_ids, o.lease_token;
end $$;
revoke all on function public.claim_service_transition_push_jobs(integer, text)
  from public, anon, authenticated;
grant execute on function public.claim_service_transition_push_jobs(integer, text) to service_role;

create or replace function public.finish_service_transition_push_job(
  p_notification_id uuid, p_lease_token uuid, p_delivered_subscription_ids uuid[],
  p_completed boolean, p_error text default null
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_updated integer;
begin
  update public.service_transition_push_outbox o
  set delivered_subscription_ids = array(
        select distinct delivered.id from unnest(o.delivered_subscription_ids ||
          coalesce(p_delivered_subscription_ids, '{}'::uuid[])) as delivered(id)
      ),
      completed_at = case when p_completed then now() else null end,
      next_attempt_at = case when p_completed then o.next_attempt_at
        else now() + make_interval(secs => least(300, power(2, least(o.attempts, 8))::integer)) end,
      lease_token = null, lease_until = null,
      last_error = case when p_completed then null else left(coalesce(p_error, 'push_delivery_pending'), 200) end
  where o.notification_id = p_notification_id and o.lease_token = p_lease_token
    and o.completed_at is null;
  get diagnostics v_updated = row_count;
  return v_updated = 1;
end $$;
revoke all on function public.finish_service_transition_push_job(uuid, uuid, uuid[], boolean, text)
  from public, anon, authenticated;
grant execute on function public.finish_service_transition_push_job(uuid, uuid, uuid[], boolean, text)
  to service_role;

create or replace function public.service_transition_push_outbox_health()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'pending', count(*),
    'ready', count(*) filter (where next_attempt_at <= now()
      and (lease_until is null or lease_until < now())),
    'overdue', count(*) filter (where created_at < now() - interval '5 minutes'),
    'repeated_failures', count(*) filter (where attempts >= 3),
    'oldest_created_at', min(created_at)
  ) from public.service_transition_push_outbox where completed_at is null;
$$;
revoke all on function public.service_transition_push_outbox_health()
  from public, anon, authenticated;
grant execute on function public.service_transition_push_outbox_health() to service_role;

notify pgrst, 'reload schema';

commit;
