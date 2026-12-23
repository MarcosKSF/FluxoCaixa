-- Banco isolado para testes. As tabelas não ficam expostas na API pública.
begin;
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create schema if not exists shalom;
revoke all on schema shalom from public, anon, authenticated;
create table if not exists shalom.accounts(
 id uuid primary key default gen_random_uuid(), email text unique not null,
 role text not null check(role in ('geral','adminvendas','vendedor')), password_hash text not null);
create table if not exists shalom.sessions(
 token_hash text primary key, account uuid references shalom.accounts on delete cascade,
 expires timestamptz not null);
create table if not exists shalom.products(
 name text primary key, price bigint not null check(price>0), stock bigint not null check(stock>=0));
create table if not exists shalom.entries(
 id uuid primary key default gen_random_uuid(), created timestamptz default now(),
 seller_id uuid, item jsonb not null);
create table if not exists shalom.version(id int primary key, revision bigint not null);
insert into shalom.version values(1,0) on conflict do nothing;
create table if not exists shalom.attempts(ip text primary key, until_ts timestamptz, n int);

create table if not exists shalom.recovery(
 code_hash text primary key, created timestamptz not null default now()
);
-- Nomes públicos do seletor de login, compartilhados pelos dois perfis.
create table if not exists shalom.profile_names(id int primary key, first_name text not null, second_name text not null);
insert into shalom.profile_names values(1,'Perfil 1','Perfil 2') on conflict do nothing;
create or replace function public.shalom_api(action text, body jsonb, session_key text, client_ip text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,shalom,extensions as $$
declare
 customer text:=regexp_replace(body->>'customerName','^[[:space:]]+|[[:space:]]+$','','g');
 actor accounts%rowtype; p products%rowtype; rev bigint; qty bigint; amount bigint;
 addr text:=lower(trim(body->>'email')); pw text:=body->>'password';
 product text:=trim(body->>'name'); e jsonb:=body->'entry'; tries int;
 first_label text; second_label text;
 sid text:=encode(digest(session_key,'sha256'),'hex');
begin
 if action='profiles' then
  return (select jsonb_build_object('first',first_name,'second',second_name) from shalom.profile_names where id=1);
 end if;
 if action='recover' then
  -- O Worker gera o segredo. A API pública nunca recebe o código de volta.
  if addr is distinct from 'admin@exemplo.com' then return '{}'::jsonb; end if;
  perform pg_advisory_xact_lock(783523);
  delete from recovery where created<=now()-interval '15 minutes';
  if exists(select from recovery where created>now()-interval '5 minutes') then return '{}'::jsonb; end if;
  insert into recovery(code_hash) values(sid);
  return jsonb_build_object('deliver',true);
 end if;
 if action='login' then
  -- O limite é para tentativas sem sucesso. Logins válidos liberam a tentativa reservada.
  delete from attempts where until_ts<now();
  insert into attempts values(client_ip,now()+interval '1 minute',1)
    on conflict(ip) do update set n=attempts.n+1 returning n into tries;
  if tries>15 then return jsonb_build_object('status',429,'error','Aguarde um minuto.'); end if;
  -- Serializa o login com a troca de senha para evitar sessões com a senha anterior.
  select * into actor from accounts where email=addr for update;
  if actor.role='geral' and jsonb_typeof(body->'password')='string' and length(pw)=64 then
   perform pg_advisory_xact_lock(783523);
   if exists(select from recovery where code_hash=encode(digest(pw,'sha256'),'hex') and created>now()-interval '15 minutes') then
    if not (body ? 'newPassword') then return jsonb_build_object('resetRequired',true); end if;
    if jsonb_typeof(body->'newPassword') is distinct from 'string' or length(trim(body->>'newPassword'))<12 or octet_length(body->>'newPassword')>72 or body->>'newPassword'=pw then
     raise exception 'Escolha outra senha com pelo menos 12 caracteres e até 72 bytes.';
    end if;
    pw:=body->>'newPassword';
    update accounts set password_hash=crypt(pw,gen_salt('bf',10)) where id=actor.id returning * into actor;
    delete from sessions where account=actor.id;
    delete from recovery;
   end if;
  end if;
  if actor.id is null or jsonb_typeof(body->'password') is distinct from 'string' or pw is null or octet_length(pw)>72 or crypt(pw,actor.password_hash) is distinct from actor.password_hash then
    return jsonb_build_object('status',401,'error','E-mail ou senha incorretos.');
  end if;
  update attempts set n=n-1 where ip=client_ip;
  delete from sessions where expires<now();
  insert into sessions values(sid,actor.id,now()+interval '8 hours');
  return '{}'::jsonb;
 elsif action='logout' then
  delete from sessions where token_hash=sid;
  return '{}'::jsonb;
 end if;
 -- As alterações de estoque, caixa e permissões compartilham a mesma transação.
 if action<>'state' then perform 1 from version where id=1 for update; end if;
 select a.* into actor from sessions s join accounts a on a.id=s.account
  where s.token_hash=sid and s.expires>now();
 if actor.id is null then return jsonb_build_object('status',401,'error','Entre novamente.'); end if;
 if action='renameProfiles' then
  if actor.role<>'geral' then return jsonb_build_object('status',403,'error','Acesso negado.'); end if;
  if jsonb_typeof(body->'first') is distinct from 'string' or jsonb_typeof(body->'second') is distinct from 'string' then raise exception 'Informe os dois nomes.'; end if;
  first_label:=trim(regexp_replace(body->>'first','[[:space:]]+',' ','g'));
  second_label:=trim(regexp_replace(body->>'second','[[:space:]]+',' ','g'));
  if length(first_label) not between 1 and 40 or length(second_label) not between 1 and 40 or lower(first_label)=lower(second_label) then raise exception 'Use nomes diferentes com até 40 caracteres.'; end if;
  update shalom.profile_names set first_name=first_label,second_name=second_label where id=1;
  return jsonb_build_object('first',first_label,'second',second_label);
 end if;
 select revision into rev from version where id=1;
 -- A consulta periódica devolve o histórico somente quando a revisão ou a conta mudou.
 if action='state' then
  if addr=actor.email and body->>'revision'=rev::text then return '{}'::jsonb; end if;
 elsif action='sell' or (action='receive' and actor.role<>'vendedor') then
  qty:=(body->>'quantity')::bigint;
  if qty is null or qty not between 1 and 1000000000 or coalesce(length(product),0) not between 1 and 60 then raise exception 'Quantidade ou produto inválido.'; end if;
  select * into p from products where lower(name)=lower(product) for update;
  if action='receive' then
   amount:=(body->>'price')::bigint;
   if amount is null or amount not between 1 and 9007199254740991 or (p.name is not null and p.price<>amount) then raise exception 'Confira o preço cadastrado.'; end if;
   if p.name is null then insert into products values(product,amount,qty);
   else update products set stock=stock+qty where name=p.name; end if;
  else
   if jsonb_typeof(body->'customerName') is distinct from 'string' or length(customer) not between 1 and 80 then
    raise exception 'Informe o nome do cliente com até 80 caracteres.';
   end if;
   if p.name is null or p.stock<qty then raise exception 'Estoque insuficiente.'; end if;
   amount:=qty*p.price;
   if amount>9007199254740991 then raise exception 'Valor acima do limite.'; end if;
   update products set stock=stock-qty where name=p.name;
   insert into entries(seller_id,item) values(actor.id,jsonb_build_object(
    'seller',actor.email,'value',amount,'date',(now() at time zone 'America/Sao_Paulo')::date,
    'category','Vendas','description',qty||' × '||p.name,
    'sale',jsonb_build_object('customerName',customer,'product',p.name,'quantity',qty,'price',p.price)));
  end if;
 elsif action in ('entry','edit') and actor.role='geral' then
  amount:=(e->>'value')::bigint;
  if amount is null or amount=0 or abs(amount)>9007199254740991 or
   coalesce(length(trim(e->>'description')),0) not between 1 and 100 or
   coalesce(length(e->>'category'),0) not between 1 and 100 or
   coalesce(e->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Confira o lançamento.'; end if;
  e:=jsonb_build_object('description',e->>'description',
    'category',e->>'category','value',amount,'date',(e->>'date')::date);
  if action='edit' then
   update entries set item=e where id=(body->>'id')::uuid and seller_id is null
    and item=((body->'original')-'id');
   if not found then raise exception 'Lançamento alterado ou indisponível. Feche e abra novamente para revisar.'; end if;
  else
   insert into entries(item) values(e);
  end if;
 elsif action='delete' and actor.role='geral' then
  delete from entries where id=(body->>'id')::uuid and seller_id is null;
  if not found then raise exception 'Lançamento indisponível.'; end if;
 elsif action='remove' and actor.role='adminvendas' then
  delete from accounts where email=addr and role='vendedor';
 elsif (action='password' and actor.role='geral') or (action in ('create','resetVendor') and actor.role='adminvendas') then
  if jsonb_typeof(body->'password') is distinct from 'string' or pw !~ '^[0-9]{4}$' then
   raise exception 'Use exatamente 4 dígitos.';
  end if;
  if action='password' then
   -- A troca do e-mail mantém a conta e o histórico da equipe deste perfil.
   if not (body ? 'email') then
    addr:=coalesce((select email from accounts where role='adminvendas'),'adminvendas@exemplo.com');
   end if;
   if addr is null or addr='admin@exemplo.com' or length(addr)>180
    or addr !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
    or exists(select from accounts where email=addr and role<>'adminvendas') then
    raise exception 'Use um e-mail válido e disponível.';
   end if;
   update accounts set email=addr,password_hash=crypt(pw,gen_salt('bf',10)) where role='adminvendas';
   if not found then
    insert into accounts(email,role,password_hash) values(addr,'adminvendas',crypt(pw,gen_salt('bf',10)));
   end if;
  elsif action='resetVendor' then
   update accounts set password_hash=crypt(pw,gen_salt('bf',10)) where email=addr and role='vendedor';
   if not found then raise exception 'Vendedor inválido.'; end if;
  else
   if (select count(*) from accounts where role='vendedor')>=5 then raise exception 'Limite de cinco vendedores atingido.'; end if;
   if addr is null or addr in ('admin@exemplo.com','adminvendas@exemplo.com') or addr !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' or length(addr)>180 or exists(select from accounts where email=addr) then raise exception 'E-mail inválido ou já utilizado.'; end if;
   insert into accounts(email,role,password_hash) values(addr,'vendedor',crypt(pw,gen_salt('bf',10)));
  end if;
  delete from sessions where account=(select id from accounts where email=addr);
 else return jsonb_build_object('status',403,'error','Acesso negado.'); end if;
 if action<>'state' then update version set revision=revision+1 where id=1 returning revision into rev; end if;
 return jsonb_build_object('role',actor.role,'email',actor.email,'revision',rev,
 'managerEmail',case when actor.role='geral' then (select email from accounts where role='adminvendas') end,
 'vendors',case when actor.role='adminvendas' then coalesce((select jsonb_agg(jsonb_build_object('email',email)) from accounts where role='vendedor'),'[]') else '[]'::jsonb end,
 'state',jsonb_build_object('products',coalesce((select jsonb_agg(to_jsonb(t) order by t.name) from products t),'[]'),
 'entries',coalesce((select jsonb_agg(item||jsonb_build_object('id',id) order by created desc) from entries
 where actor.role='geral' or (actor.role='adminvendas' and seller_id is not null) or seller_id=actor.id),'[]')));
end $$;
revoke all on function public.shalom_api(text,jsonb,text,text) from public, anon, authenticated;
grant execute on function public.shalom_api(text,jsonb,text,text) to service_role;
commit;
