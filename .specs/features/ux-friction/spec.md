# Atritos de uso — UXF

Pedido do proprietário em 15/12/2026: refinar os atritos de uso do CRM, sem
redesenho. A auditoria cobriu sessão, painel, pedidos, clientes, Caixa de
Entrada e telas de apoio, com dados sintéticos, em 390, 768 e 1366 px. O
contrato visual continua em [design.md](../../../design.md). Tarefas em
[tasks.md](tasks.md).

## Problema

O visual aprovado funciona. O atrito estava no que a tela fazia sem avisar:
perdia texto, áudio, filtro ou posição; ficava parada depois de a sessão
expirar; e executava ações sem volta com um toque.

## Fora de escopo

- Contratos REST, autorização, migrações, agente e fluxos do n8n.
- Duração da sessão, regra do código de conexão do WhatsApp (some ao ocultar a
  aba), CEP de origem do frete e etapa de produção na página do pedido: são
  decisões do proprietário.

## Requisitos

### UXF-01 — Sessão, conexão e contador

1. WHEN a sessão termina com a aba aberta THEN o shell SHALL mostrar o login,
   dizer que a sessão expirou e, depois do login da mesma pessoa, voltar à
   página em que ela estava.
2. Só a resposta 401/403 de `/api/v1/sessions/current` SHALL encerrar a sessão
   na tela. Outra recusa, aba que volta após 1 min oculta ou fluxo ao vivo
   recusado só pedem essa conferência, limitada a uma a cada 30 s.
3. **Negativo:** rede, 429 ou 5xx na conferência SHALL NOT deslogar; 403 por
   falta de permissão SHALL NOT deslogar; outra pessoa que entra no mesmo
   navegador SHALL NOT herdar a página nem as marcas de não lida.
4. WHEN o fluxo ao vivo é fechado por resposta diferente de 200 THEN a conexão
   SHALL ser refeita sozinha, com espera crescente e aleatória até 60 s.
5. No celular, o estado da conexão SHALL ter texto enquanto não estiver ativa.
6. `stream.reset` SHALL NOT zerar o contador de não lidas. A marca só sai
   quando a leitura de Responder, completa, não traz mais a conversa.
7. O foco por teclado SHALL NOT ficar atrás da barra superior, da barra
   inferior nem de rodapé fixo.

### UXF-02 — Página do pedido

1. WHEN a pessoa aciona "Gerar pedido" com salvamento em andamento THEN a tela
   SHALL esperar o fim e só então reavaliar passo, permissão e versão.
2. Com salvamento recusado ou valor inválido na tela, o diálogo SHALL NOT
   abrir: o foco vai ao campo e o motivo aparece junto ao botão.
3. O campo recusado SHALL manter o valor digitado e oferecer "Tentar de novo".
   Em conflito de versão, o aviso SHALL dizer, antes do clique, que recarregar
   descarta o que foi digitado na seção.
4. O total pedido para confirmação SHALL ser o que será gravado: peças + frete.
5. Sair da página com salvamento recusado SHALL perguntar antes. **Negativo:**
   sem falha, ou com a sessão encerrada, SHALL NOT perguntar.

### UXF-03 — Lista de pedidos

1. Filtro, período e vendedor SHALL ficar no endereço. Voltar de um pedido
   SHALL restaurar filtro, busca, quantidade carregada, posição e foco.
2. **Privacidade:** o termo buscado pode ser nome ou telefone; SHALL NOT ir
   para endereço, histórico ou armazenamento do navegador. Fica em memória, por
   usuário, por uma volta, e some ao sair da sessão.
3. "Marcar como entregue" SHALL confirmar antes. Nova tentativa usa a mesma
   chave de idempotência; 403, 404 e 409 bloqueiam o reenvio.
4. Enquanto houver mais páginas, os grupos SHALL dizer que a contagem é a dos
   pedidos carregados.
5. Ao trocar de filtro, as linhas anteriores SHALL permanecer esmaecidas e fora
   de alcance até a resposta; falha as remove.

### UXF-04 — Clientes

1. `stream.reset` não prova perda de acesso: o servidor o envia também para
   evento que a pessoa não pode ver. A tela SHALL reler lista e ficha e, se a
   confirmação vier em até 400 ms, nada SHALL mudar: conteúdo, foco, rolagem e
   texto em digitação.
2. 403/404 na releitura SHALL remover conteúdo e rascunho na hora. Sem
   confirmação em 400 ms, ou com falha, o conteúdo SHALL ficar oculto (tela,
   tabulação e árvore de acessibilidade) até nova leitura confirmar.
3. O prazo conta do primeiro reset não confirmado; resets seguidos SHALL NOT o
   renovar. Resposta pedida antes do último reset SHALL NOT repor conteúdo.
4. Escolher um cliente no celular SHALL levar à ficha; voltar SHALL devolver a
   busca, a posição e a linha.
5. Esc e "Cancelar" no cadastro SHALL perguntar só quando houver alteração.

### UXF-05 — Conversa

1. Transferência concluída SHALL levar o vendedor à lista com o nome de quem
   recebeu, mesmo quando o evento ao vivo tira o acesso antes da resposta.
2. Durante o envio, o campo SHALL manter texto e foco. Aceito o envio, só o
   rascunho enviado é limpo e o histórico volta ao fim.
3. Falha de envio SHALL distinguir recusa ("Mensagem não enviada") de resultado
   incerto ("Não foi possível confirmar o envio", com pedido de conferir o
   histórico). O texto é mantido nos dois casos.
4. A busca SHALL ignorar acentos e pontuação de telefone, dizer a aba
   procurada e oferecer as outras.
5. Conversa que não abre SHALL oferecer volta e nova tentativa. Acesso negado
   SHALL NOT oferecer nova tentativa.

### UXF-06 — Áudio e anexo em preparo

1. Mensagem nova do cliente SHALL preservar gravação, arquivo, legenda e foco.
2. Trocar de conversa, descartar ou perder a resposta (conversa encerrada ou
   transferida) SHALL apagar o preparo.
3. Upload recusado por versão recarrega sozinho até três vezes, com chave nova.
   Envio recusado por versão SHALL esperar novo clique, com a mesma mídia; a API
   vincula cada mídia a uma só mensagem.

### UXF-07 — Painel e telas de apoio

1. Voltar ao painel SHALL restaurar filtro e item das providências.
2. Desconectar o WhatsApp ou o Melhor Envio SHALL confirmar no lugar e dizer o
   que deixa de funcionar.
3. O gráfico diário SHALL abrir no dia selecionado, sem animação.
4. Em Usuários, o menu de cada conta SHALL estar sempre ao alcance; falha de
   leitura SHALL oferecer nova tentativa; editar SHALL usar diálogo modal, com
   confirmação de descarte só quando houver alteração.
5. O deslocamento de layout durante a carga SHALL ficar abaixo de 0,1.

## Acessibilidade

Todo requisito vale por teclado, em claro e escuro, com alvo de 44 px no toque,
contorno de campo com contraste de 3:1 e estado dito também em texto.
