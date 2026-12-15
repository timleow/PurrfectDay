-- Move the care menu from family-wide configuration to each cat. Keep the old
-- family column during rollout so older app versions can still read it.
alter table public.cats
  add column care_actions jsonb not null default '[]'::jsonb
  check (jsonb_typeof(care_actions) = 'array');

update public.cats c
set care_actions = f.care_actions
from public.families f
where f.id = c.family_id
  and jsonb_array_length(f.care_actions) > 0;

-- Capture the best available label/icon/unit for older rows created before
-- action snapshots were added. Custom metrics are resolved from the copied
-- family action definitions; built-in values use their original labels.
with legacy_action as (
  select
    e.id,
    (select item ->> 'name' from jsonb_array_elements(c.care_actions) item where item ->> 'key' = case e.metric
      when 'wet_food' then 'cans'
      when 'teeth_pawing' then 'teethPawing'
      when 'ear_cleaning' then 'ears'
      when 'play' then 'played'
      when 'poop' then 'pooped'
      when 'pee' then 'peed'
      else e.metric
    end limit 1) as action_name,
    (select item ->> 'icon' from jsonb_array_elements(c.care_actions) item where item ->> 'key' = case e.metric
      when 'wet_food' then 'cans'
      when 'teeth_pawing' then 'teethPawing'
      when 'ear_cleaning' then 'ears'
      when 'play' then 'played'
      when 'poop' then 'pooped'
      when 'pee' then 'peed'
      else e.metric
    end limit 1) as action_icon,
    (select item ->> 'unit' from jsonb_array_elements(c.care_actions) item where item ->> 'key' = case e.metric
      when 'wet_food' then 'cans'
      when 'teeth_pawing' then 'teethPawing'
      when 'ear_cleaning' then 'ears'
      when 'play' then 'played'
      when 'poop' then 'pooped'
      when 'pee' then 'peed'
      else e.metric
    end limit 1) as action_unit
  from public.care_events e
  join public.cats c on c.id = e.cat_id
)
update public.care_events e
set
  action_name_snapshot = coalesce(
    e.action_name_snapshot,
    legacy_action.action_name,
    case e.metric
      when 'treats' then 'Dental treats'
      when 'kibble' then 'Spoons of kibble'
      when 'wet_food' then 'Cans of wet food'
      when 'teeth_pawing' then 'Pawing at teeth'
      when 'fountain' then 'Fountain top-up'
      when 'poop' then 'Pooped today'
      when 'pee' then 'Peed today'
      when 'ear_cleaning' then 'Ears cleaned'
      when 'play' then 'Playtime'
      else e.metric
    end
  ),
  action_icon_snapshot = coalesce(
    e.action_icon_snapshot,
    legacy_action.action_icon,
    case e.metric
      when 'treats' then 'treat'
      when 'kibble' then 'bowl'
      when 'wet_food' then 'medical'
      when 'teeth_pawing' then 'paw'
      when 'fountain' then 'drop'
      when 'poop' then 'poop'
      when 'pee' then 'pee'
      when 'ear_cleaning' then 'ear'
      when 'play' then 'play'
      else 'paw'
    end
  ),
  action_unit_snapshot = coalesce(e.action_unit_snapshot, legacy_action.action_unit, e.unit)
from legacy_action
where legacy_action.id = e.id
  and (e.action_name_snapshot is null
   or e.action_icon_snapshot is null
   or e.action_unit_snapshot is null);

comment on column public.cats.care_actions is 'This cat’s care menu configuration and custom action definitions.';

-- Device-specific Web Push endpoints. Users can only manage their own devices;
-- the Edge Function uses its server-side service key to deliver to family peers.
create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique,
  subscription jsonb not null check (jsonb_typeof(subscription) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index push_subscriptions_user_idx on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;
grant select, insert, update, delete on public.push_subscriptions to authenticated;

create policy "users manage their own push subscriptions"
  on public.push_subscriptions
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create trigger push_subscriptions_set_updated_at
  before update on public.push_subscriptions
  for each row execute function public.set_updated_at();

comment on table public.push_subscriptions is 'Browser Web Push subscriptions owned by each signed-in person.';
