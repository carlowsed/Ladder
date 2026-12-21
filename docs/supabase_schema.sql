-- Ladder tasks with per-user isolation.
-- Run in the Supabase SQL Editor for project aasttlrqdivjwdtmtpdq.

create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  description text not null default '',
  category text not null default 'Other',
  priority text not null default 'Medium'
    check (priority in ('Low', 'Medium', 'High')),
  deadline date not null,
  estimated_hours numeric(8, 2) not null default 0
    check (estimated_hours >= 0),
  completed boolean not null default false,
  status text not null default 'Pending',
  created_at timestamptz not null default now(),
  -- Retained for Ladder's calendar planner.
  start_time time,
  end_time time,
  constraint ladder_valid_schedule check (
    (start_time is null and end_time is null)
    or (start_time is not null and end_time is not null and end_time > start_time)
  )
);

create index if not exists tasks_user_deadline_idx
  on public.tasks (user_id, deadline);

alter table public.tasks enable row level security;

drop policy if exists "Users can read their own Ladder tasks" on public.tasks;
create policy "Users can read their own Ladder tasks"
  on public.tasks for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can create their own Ladder tasks" on public.tasks;
create policy "Users can create their own Ladder tasks"
  on public.tasks for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their own Ladder tasks" on public.tasks;
create policy "Users can update their own Ladder tasks"
  on public.tasks for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can delete their own Ladder tasks" on public.tasks;
create policy "Users can delete their own Ladder tasks"
  on public.tasks for delete to authenticated
  using ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.tasks to authenticated;
