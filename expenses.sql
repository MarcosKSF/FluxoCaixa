-- Instalar uma vez, após online.sql. Nenhuma carga ou atualização de dados.
begin;
create table shalom.bills (
 id uuid primary key default gen_random_uuid(),
 created timestamptz not null default now(),
 description text not null check(length(trim(description)) between 1 and 80),
 category text not null check(length(trim(category)) between 1 and 100),
 amount bigint not null check(amount between 1 and 99999999900),
 posted date not null, due date
);
create table shalom.bill_payments (
 id uuid primary key default gen_random_uuid(),
 bill_id uuid not null references shalom.bills(id),
 created timestamptz not null default now(),
 paid_on date not null, amount bigint not null check(amount>0)
);
alter table shalom.bills enable row level security;
alter table shalom.bill_payments enable row level security;
create index bill_payments_parent on shalom.bill_payments(bill_id);
revoke all on shalom.bills, shalom.bill_payments from public, anon, authenticated;

create function public.shalom_expenses(action text, body jsonb, session_key text, client_ip text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,shalom,extensions as $$
declare
 result jsonb; b jsonb:=body->'bill'; e jsonb:=body->'entry';
 bid uuid; pid uuid; bill bills%rowtype; payment bill_payments%rowtype;
 total bigint; rem bigint; amt bigint; posted_on date; items jsonb; expenses jsonb;
 is_payment boolean:=action in ('edit','delete') and left(body->>'id',4)='pay:';
begin
 -- Mesmo bloqueio da API original. Consultas periódicas sem alterações são baratas.
 if action in ('bill','pay','deleteBill') or is_payment then
  perform 1 from version where id=1 for update;
  result:=public.shalom_api('state','{}',session_key,client_ip);
  if result->>'role' is distinct from 'geral' then
   if result ? 'status' then return result; end if;
   return jsonb_build_object('status',403,'error','Acesso negado.');
  end if;
  if is_payment then
   pid:=substr(body->>'id',5)::uuid;
   select * into strict payment from bill_payments where id=pid;
   bid:=payment.bill_id;
  else bid:=(body->>'id')::uuid;
  end if;
  if bid is not null then
   select * into bill from bills where id=bid;
   if not found then raise exception 'Despesa indisponível.'; end if;
   select coalesce(sum(p.amount),0) into total from bill_payments p where p.bill_id=bid;
   rem:=bill.amount-total;
  end if;
  if action='bill' then
   if coalesce(b->>'amount','') !~ '^[0-9]{1,11}$' or coalesce(b->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or coalesce(b->>'due','') !~ '^([0-9]{4}-[0-9]{2}-[0-9]{2})?$' then raise exception 'Confira a despesa.'; end if;
   amt:=(b->>'amount')::bigint;
   if bid is null then
    insert into bills(description,category,amount,posted,due)
     values(trim(b->>'description'),trim(b->>'category'),amt,(b->>'date')::date,nullif(b->>'due','')::date);
   else
    if body->>'revision' is distinct from result->>'revision' then raise exception 'Reabra a despesa.'; end if;
    if amt<total then raise exception 'Valor inferior às baixas.'; end if;
    update bills set description=trim(b->>'description'),category=trim(b->>'category'),amount=amt,
     posted=(b->>'date')::date,due=nullif(b->>'due','')::date where id=bid;
   end if;
  elsif action='deleteBill' then
   if total>0 then raise exception 'Desfaça as baixas antes de excluir.'; end if;
   delete from bills where id=bid;
  elsif action='delete' then
   delete from bill_payments where id=pid;
  else
   if coalesce(e->>'value','') !~ '^-[1-9][0-9]{0,10}$' or coalesce(e->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    then raise exception 'Confira a baixa.'; end if;
   amt:=-(e->>'value')::bigint; posted_on:=(e->>'date')::date;
   if bid is null or amt>rem+coalesce(payment.amount,0) then raise exception 'Baixa superior ao saldo.'; end if;
   if action='pay' then
    if body->>'balance' is distinct from rem::text then raise exception 'Saldo alterado. Reabra a despesa.'; end if;
    insert into bill_payments(bill_id,paid_on,amount) values(bid,posted_on,amt);
   else
    if body->'original'->>'date' is distinct from payment.paid_on::text or
       body->'original'->>'value' is distinct from (-payment.amount)::text or
       body->'original'->>'description' is distinct from bill.description or
       body->'original'->>'category' is distinct from bill.category then raise exception 'Baixa alterada. Reabra a despesa.'; end if;
    update bill_payments set paid_on=posted_on,amount=amt where id=pid;
   end if;
  end if;
  update version set revision=revision+1 where id=1;
  result:=public.shalom_api('state','{}',session_key,client_ip);
 else
  result:=public.shalom_api(action,body,session_key,client_ip);
 end if;
 if result->>'role' is distinct from 'geral' or not(result ? 'state') then return result; end if;
 -- Uma saída virtual por saldo em aberto. As baixas nunca entram como receitas.
 with grouped as (
  select d.*,d.amount-coalesce(sum(p.amount),0) as outstanding,
   coalesce(jsonb_agg(jsonb_build_object('id','pay:'||p.id,'billId',d.id,'description',d.description,
    'category',d.category,'value',-p.amount,'date',p.paid_on) order by p.created desc)
    filter(where p.id is not null),'[]') as history
  from bills d left join bill_payments p on p.bill_id=d.id group by d.id
 )
 select coalesce(jsonb_agg(jsonb_build_object('id',id,'description',description,'category',category,
  'date',posted,'due',coalesce(due::text,''),'amount',amount,'payments',history) order by created desc),'[]'),
  coalesce(jsonb_agg(jsonb_build_object('id',id,'billId',id,'description',description,
   'category',category,'date',posted,'value',-outstanding)) filter(where outstanding>0),'[]')
 into expenses,items from grouped;
 return jsonb_set(jsonb_set(result,'{state,bills}',expenses),'{state,entries}',(result#>'{state,entries}')||items);
end $$;
revoke all on function public.shalom_expenses(text,jsonb,text,text) from public, anon, authenticated;
grant execute on function public.shalom_expenses(text,jsonb,text,text) to service_role;
notify pgrst, 'reload schema';
commit;
