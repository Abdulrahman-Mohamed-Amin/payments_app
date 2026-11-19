-- سجل المبالغ المستلمة لكل دفعة (يُعرض داخل نافذة "دفعة جزئية")
-- شغّل هذا الملف مرة واحدة من Supabase Dashboard → SQL Editor

create table if not exists public.payment_receipts (
  id          uuid primary key default gen_random_uuid(),
  payment_id  uuid not null references public.payments(id) on delete cascade,
  amount      numeric not null,                -- المبلغ المستلم (سالب عند تصحيح بالنقص)
  kind        text not null default 'receipt' check (kind in ('receipt', 'correction')),
  created_at  timestamptz not null default now()
);

create index if not exists payment_receipts_payment_id_idx on public.payment_receipts(payment_id);

alter table public.payment_receipts enable row level security;

drop policy if exists "payment_receipts_authenticated_all" on public.payment_receipts;
create policy "payment_receipts_authenticated_all" on public.payment_receipts
  for all to authenticated using (true) with check (true);
