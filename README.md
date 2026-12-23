# Comunidade Católica Shalom

## Primeiro acesso

Use Node.js 22.17 ou mais recente com node:sqlite. Em uma instalação nova, rode npm ci e npm run build. Na pasta já preparada, abra o PowerShell e execute

    npm.cmd start

Mantenha o terminal aberto. No primeiro início, guarde a senha aleatória exibida apenas uma vez para admin@exemplo.com. A senha antiga de demonstração foi desativada. Acesse http://127.0.0.1:3030 pelo navegador.

1. O Admin Geral acessa o painel, caixa, estoque e vendas. Em Acessos, renomeia os dois perfis e define o e-mail e o PIN do Admin de Vendas do perfil selecionado. A alteração encerra as sessões do AdminVendas.
2. AdminVendas gerencia estoque, registra vendas e cadastra até cinco vendedores ativos em Acessos. Revogar um acesso libera a vaga e encerra suas sessões.
3. Cada vendedor registra vendas e vê seu histórico. O saldo é compartilhado. O servidor valida cada venda e as telas consultam alterações a cada dois segundos.

## Recuperação do Admin Geral

O envio fica desativado até configurar RESEND_API_KEY no ambiente do servidor. RECOVERY_FROM é opcional para um remetente verificado. O destinatário é fixo em maceio@comshalom.org. Senhas temporárias locais expiram em 15 minutos ou ao reiniciar. A senha antiga só muda após a confirmação.

## Vários dispositivos

Use uma única instância do servidor. Por padrão, somente o próprio computador pode conectar. Para um teste em rede privada de confiança, pare o servidor com Ctrl+C e execute no PowerShell, substituindo o IP pelo IPv4 local do computador servidor.

    $env:HOST = '192.168.1.10'
    npm.cmd start

Abra o endereço exibido em todos os aparelhos da rede. A porta 3030 precisa estar acessível. O servidor usa HTTP sem criptografia. Para operação com credenciais reais, mantenha o servidor local atrás de um proxy HTTPS com o cabeçalho Host original. Não exponha a porta diretamente à internet.

## Manutenção

O arquivo caixa.sqlite guarda o Perfil 1, os nomes dos eventos e o Admin Geral compartilhado. O arquivo caixa.sqlite.perfil2.sqlite guarda a equipe e os lançamentos do Perfil 2. Inclua ambos no backup. Com o servidor parado, faça cópias de segurança e proteja o acesso à pasta. Não apague o banco para trocar senhas. Sessões expiram em oito horas ou ao reiniciar. O recurso node:sqlite ainda é experimental no Node 22.17.

npm.cmd test compila o projeto e roda os testes de regras de negócio e API. Os testes usam SQLite e PostgreSQL (PGlite) em memória e dois arquivos SQLite temporários para validar a persistência após reiniciar. O teste do Worker simula as chamadas ao Supabase e ao Resend, sem disparar e-mails. Consulte [ONLINE.md](ONLINE.md) para a publicação. Edite app.ts, sales.ts e server.ts e rode npm.cmd run build antes de reiniciar.
