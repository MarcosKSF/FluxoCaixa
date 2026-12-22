-- Instalar após expenses.sql, antes de publicar o Worker com comandas.
begin;
create or replace function public.shalom_checkout(body jsonb, session_key text, client_ip text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,shalom,extensions as $$
declare
 actor accounts%rowtype;
 old_product jsonb:=body->'originalProduct';
 draft jsonb:=body->'product';
 new_name text:=trim(draft->>'name');
 original_price bigint;
 original entries%rowtype;
 op text := coalesce(body->>'operation','checkout');
 sale_data jsonb;
 product products%rowtype;
 item jsonb;
 lines jsonb := '[]';
 summary text := '';
 units bigint;
 total numeric := 0;
 ticket text := body->>'orderId';
 method text := body->>'paymentMethod';
 customer text := nullif(trim(body->>'customer'),'');
begin
 -- Serializa o fechamento com vendas avulsas e reposições.
 perform 1 from version where id=1 for update;
 select a.* into actor from sessions s join accounts a on a.id=s.account
 where s.token_hash=encode(digest(session_key,'sha256'),'hex') and s.expires>now();
 if actor.id is null then return jsonb_build_object('status',401,'error','Entre novamente.'); end if;
 -- A validação de perfil é feita aqui mesmo se alguém chamar a API diretamente.
 if op in ('editStock','deleteStock') then
  if actor.role not in ('geral','adminvendas') then return jsonb_build_object('status',403,'error','Acesso negado.'); end if;
  select * into product from products where name=old_product->>'name' for update;
  if not found or product.price::text is distinct from old_product->>'price' or product.stock::text is distinct from old_product->>'stock'
   then raise exception 'Estoque alterado. Reabra o produto para conferir.'; end if;
  if op='deleteStock' then
   delete from products where name=product.name;
  else
   if coalesce(length(new_name),0) not between 1 and 60 or coalesce(draft->>'price','') !~ '^[1-9][0-9]{0,15}$'
    or (draft->>'price')::numeric>9007199254740991 or coalesce(draft->>'stock','') !~ '^[0-9]{1,10}$' or (draft->>'stock')::numeric>1000000000
    then raise exception 'Confira o produto, preço e quantidade.'; end if;
   if exists(select from products where lower(name)=lower(new_name) and name<>product.name) then raise exception 'Produto já cadastrado.'; end if;
   if new_name<>product.name and exists(select from entries e where e.item#>>'{sale,product}'=product.name or
    e.item#>'{sale,items}' @> jsonb_build_array(jsonb_build_object('product',product.name)))
    then raise exception 'O nome identifica vendas anteriores.'; end if;
   update products set name=new_name,stock=(draft->>'stock')::bigint,price=(draft->>'price')::bigint where name=product.name;
  end if;
  update version set revision=revision+1 where id=1;
  return public.shalom_expenses('state','{}',session_key,client_ip);
 end if;
 if op in ('editSale','deleteSale') then
  if actor.role not in ('geral','adminvendas') then
   return jsonb_build_object('status',403,'error','Acesso negado.');
  end if;
  select * into original from entries where id=(body->>'id')::uuid and seller_id is not null and entries.item ? 'sale' for update;
  if not found or coalesce(original.item->>'saleRevision','0') is distinct from body->>'revision'
   then raise exception 'Venda alterada ou excluída. Confira o histórico.'; end if;
  -- O estorno e a nova baixa são atômicos. Uma falha na validação reverte ambos.
  for item in select jsonb_array_elements(coalesce(original.item#>'{sale,items}',jsonb_build_array(original.item->'sale'))) loop
   update products set stock=stock+(item->>'quantity')::bigint where lower(name)=lower(item->>'product');
   if not found then insert into products(name,price,stock) values(item->>'product',(item->>'price')::bigint,(item->>'quantity')::bigint); end if;
  end loop;
  if op='deleteSale' then
   delete from entries where id=original.id;
   update version set revision=revision+1 where id=1;
   return public.shalom_expenses('state','{}',session_key,client_ip);
  end if;
  ticket:=replace(original.id::text,'-','');
 elsif op<>'checkout' then raise exception 'Operação inválida.';
 end if;
 if method is null or method not in ('Débito','Crédito','Pix','Dinheiro','Vale')
 then raise exception 'Confira a forma de pagamento.'; end if;
 if (body ? 'customer' and jsonb_typeof(body->'customer') <> 'string') or length(customer)>80
 then raise exception 'Confira o nome do cliente.'; end if;
 if coalesce(ticket,'') !~ '^[0-9a-f]{32}$' or jsonb_typeof(body->'items') is distinct from 'array'
    or jsonb_array_length(body->'items')=0 then raise exception 'Confira a comanda.'; end if;
 if op='checkout' and exists(select 1 from entries where id=ticket::uuid) then
  raise exception 'Confira o histórico. Esta comanda já foi registrada.';
 end if;
 for item in select jsonb_array_elements(body->'items') loop
  select * into product from products where name=item->>'product' for update;
  if not found then raise exception 'Produto indisponível.'; end if;
  if op='editSale' then
   select (i->>'price')::bigint into original_price from jsonb_array_elements(coalesce(original.item#>'{sale,items}',jsonb_build_array(original.item->'sale'))) i where i->>'product'=product.name;
   product.price:=coalesce(original_price,product.price);
  end if;
  if item->>'price' is distinct from product.price::text
     or coalesce(item->>'quantity','') !~ '^[1-9][0-9]{0,15}$'
     or lines @> jsonb_build_array(jsonb_build_object('product',product.name))
     then raise exception 'Confira os produtos, quantidades e preços.'; end if;
  units:=(item->>'quantity')::bigint;
  if units>product.stock then raise exception 'Estoque insuficiente para %.',product.name; end if;
  total:=total+units::numeric*product.price;
  if total>9007199254740991 then raise exception 'Valor acima do limite.'; end if;
  -- Uma falha em qualquer linha reverte todas as baixas desta transação.
  update products set stock=stock-units where name=product.name;
  lines:=lines||jsonb_build_array(jsonb_build_object('product',product.name,'quantity',units,'price',product.price));
  summary:=concat_ws(' · ',nullif(summary,''),units||' × '||product.name);
 end loop;
 sale_data:=jsonb_build_object('value',total,'category','Vendas','description',summary,
  'sale',jsonb_strip_nulls(jsonb_build_object('orderId',ticket,'items',lines,'customer',customer,'paymentMethod',method)));
 if op='editSale' then
  update entries set item=original.item||sale_data||jsonb_build_object('saleRevision',(body->>'revision')::bigint+1) where id=original.id;
 else
  insert into entries(id,seller_id,item) values(ticket::uuid,actor.id,sale_data||jsonb_build_object(
   'seller',actor.email,'date',(now() at time zone 'America/Sao_Paulo')::date));
 end if;
 update version set revision=revision+1 where id=1;
 return public.shalom_expenses('state','{}',session_key,client_ip);
end $$;
revoke all on function public.shalom_checkout(jsonb,text,text) from public,anon,authenticated;
grant execute on function public.shalom_checkout(jsonb,text,text) to service_role;
notify pgrst, 'reload schema';
commit;
