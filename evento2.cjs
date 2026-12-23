// Gera a instalação inicial em uma transação, sem copiar contas ou dados.
const fs = require("node:fs");
const scripts = ["online.sql", "expenses.sql", "checkout.sql"].map((file) =>
  fs
    .readFileSync(file, "utf8")
    .replace(/^\uFEFF/, "")
    .replace(/^begin;|^commit;/gim, "")
    // A tabela de nomes pertence ao perfil principal e já existe na instalação.
    .replace(
      /^(create table if not exists|insert into) shalom\.profile_names.*$/gm,
      "",
    )
    .replace(/\bshalom(?!\.profile_names\b)(?=\b|_)/g, "shalom2"),
);
// Apenas o Admin Geral usa a sessão original. Consultar a cada operação
// também respeita a expiração, a recuperação de senha e o logout.
for (const i of [0, 2]) {
  const guard = "if actor.id is null then return";
  if (!scripts[i].includes(guard))
    throw Error("Verifique a autorização do perfil 2");
  scripts[i] = scripts[i].replace(
    guard,
    `if actor.id is null then
    select a.* into actor from shalom.sessions s join shalom.accounts a on a.id=s.account
    where s.token_hash=encode(digest(session_key,'sha256'),'hex')
      and s.expires>now() and a.role='geral';
  end if;
  ` + guard,
  );
}
if (!scripts[0].includes("if action='recover' then"))
  throw Error("Verifique o login compartilhado do Admin Geral");
scripts[0] = scripts[0].replace(
  "if action='recover' then",
  `
  if action='recover' or (action='login' and addr='admin@exemplo.com') then
    return public.shalom_api(action,body,session_key,client_ip);
  end if;
  if action='logout' then
    perform public.shalom_api(action,body,session_key,client_ip);
  end if;
  if action='recover' then`,
);
scripts[0] +=
  "\nalter table shalom2.accounts add constraint local_roles check(role <> 'geral' and email <> 'admin@exemplo.com');";
const sql = ["begin;", "create schema shalom2;", ...scripts, "commit;"].join(
  "\n",
);
if (require.main === module) fs.writeFileSync("build/evento2.sql", sql);
module.exports = sql;
