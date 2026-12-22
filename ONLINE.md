# Ambiente de testes

Acesse https://shalom-caixa-teste.vertice-caixa.workers.dev e use somente dados fictícios.
O banco de teste é independente de caixa.sqlite. O site não importa dados locais.
O administrador usa admin@exemplo.com. No PowerShell do usuário Windows que fez a primeira publicação, execute .\Acesso-Online.ps1 para consultar a senha. Guarde-a em um gerenciador de senhas.

## Atualizar

1. Rode npm.cmd test e node assets.cjs na raiz do projeto. Confira o conteúdo de build/online.
2. Para mudanças de banco, revise online.sql antes de aplicar no projeto Supabase nmeyshmjroavgcgpkcwt. A função shalom_api usa as tabelas privadas do esquema shalom. A criação inicial do administrador é separada.
   Para uma instalação nova, execute `online.sql`, depois `expenses.sql` uma única vez e, por último, `checkout.sql`. Se Despesas já estiver instalada, aplique apenas `checkout.sql` antes de publicar o Worker desta versão. A função `shalom_checkout` valida as permissões e mantém vendas e estoque na mesma transação.
3. Com a conta da Cloudflare conectada, use npx.cmd wrangler@4 deploy. O Worker usa os segredos SUPABASE_URL e SUPABASE_KEY já configurados. Não coloque chaves no HTML, no Git ou em build/online.
4. Confira o login, a atualização do estoque e a saída. Os commits do GitHub não publicam automaticamente.

O servidor SQLite local usa server.ts. O ambiente online usa worker.ts e online.sql. Ao mudar regras de negócio, revise os dois caminhos.

## Recuperação de senha

A função depende de um remetente habilitado no Resend. Para ativar, cadastre uma chave de envio como segredo RESEND_API_KEY no Worker shalom-caixa-teste e publique a configuração. Para um domínio verificado, configure também RECOVERY_FROM com o endereço autorizado. O remetente padrão onboarding@resend.dev é para testes com a própria caixa de cadastro no Resend. Não coloque a chave no Git.

O Admin Geral informa admin@exemplo.com e clica em Recuperar senha. O endereço fixo de entrega é maceio@comshalom.org. A senha temporária vale 15 minutos. Digite-a no login, clique em Entrar e escolha a nova senha. A confirmação encerra as sessões anteriores e invalida todos os códigos. Após a troca, Acesso-Online.ps1 continua mostrando apenas a senha inicial.
