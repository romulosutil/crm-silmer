# Recuperação de leads no WhatsApp

[REC-14 / REC-T05](../../.specs/features/lead-recovery/spec.md) ·
[ADR 107](../adr/107-duas-retomadas-no-modo-agente.md).

## Configurar o piloto

O código inicia com `LEAD_RECOVERY_ENABLED=false`. A migração 0096 guarda
opt-ins e tentativas. A conta deve receber inbound e recibos de entrega pelo
transporte Meta no CRM. A ponte Evolution continua atendendo pelo fluxo
existente; a recuperação fora de 24 horas usa a API de modelos da Plataforma
WhatsApp Business. [Política de mensagens](https://whatsappbusiness.com/policy/).

1. Homologue a mesma linha Meta para envio, inbound e recibos. Informe seu
   identificador em `LEAD_RECOVERY_META_PHONE_NUMBER_ID`.
2. Aprove dois modelos `pt_BR` na Meta, ambos com uma variável posicional de
   corpo `{{1}}`. Configure os nomes efetivamente aprovados em
   `LEAD_RECOVERY_TEMPLATE_EVENING` e `LEAD_RECOVERY_TEMPLATE_MORNING`.
   Os corpos precisam coincidir com estes textos para o histórico do CRM
   representar a mensagem enviada:

   - **17h**. Oi! Você ainda quer conversar sobre {{1}}? Posso ajudar a retomar por aqui. Para parar os lembretes, responda SAIR.
   - **9h**. Bom dia! Se quiser seguir com {{1}}, me diga o que você precisa confirmar. Para parar os lembretes, responda SAIR.

3. Registre apenas conversas do piloto em `crm.lead_recovery_permissions`.
   `consent_reference` aponta para a evidência privada de opt-in,
   `granted_at` guarda o instante do aceite, e `revoked_at` interrompe
   autorizações futuras. Receber uma mensagem ou entrar em Sem retorno
   não cria opt-in. A equipe registra revogações recebidas por outros
   canais. Mensagens de desistência reconhecíveis no histórico do WhatsApp
   também impedem a reserva.
4. Gere o workflow inativo com
   `node ops/n8n/workflows/create-lead-recovery-workflow.mjs saída.json vínculos-privados.json`.
   Os vínculos contêm `crmBaseUrl`, `graphVersion`, e `crmCredential` e
   `metaCredential` com seus pares `id` / `name`. Use uma credencial Basic
   técnica do CRM e a credencial WhatsApp da conta oficial no n8n.
   Importe o JSON sem ativar. Confira a retenção desligada.
5. Rode o canário em ambiente isolado, com a flag e o workflow ativos
   apenas nesse ambiente e um número de teste autorizado. Comprove autoria e
   entrega na Inbox, ausência de segunda mensagem ao responder ou assumir,
   e bloqueio de repetição por timeout. Depois, configure
   `LEAD_RECOVERY_CUTOFF` em UTC para iniciar o recorte, habilite a flag e
   ative somente o workflow homologado. Conversas que já estavam silenciosas
   na data de corte ficam fora do lote.

As janelas aceitam reservas de 17h00 a 17h04 e de 9h00 a 9h04 em São Paulo,
segunda a sexta, excluídos os feriados do calendário comercial do CRM.
Para a cadência de retomada, os feriados fixos e as datas de Carnaval,
Sexta-feira Santa e Corpus Christi são calculados a cada ano. Feriados
estaduais e municipais ficam fora desse calendário.
Conversas com atendimento humano, venda confirmada, perda ativa, envio
pendente ou incerto e contexto insuficiente ficam fora do piloto.

## Operar

O workflow lê `POST /api/v1/integrations/n8n/lead-recovery/candidates` com
objeto vazio. Chama `/lead-recovery/reserve` com `conversation_id` antes de
cada tentativa. A preparação devolve um token cifrado, vinculado à execução,
ao ciclo e à janela, com validade de 30 segundos. Chama
`/lead-recovery/dispatch` com `reservation` imediatamente antes da Meta.
O CRM exige Basic e o workflow `silmer-lead-recovery-v1` na versão `1.1`.
A autorização final revalida posse, opt-in, contexto, limites e janela.
Somente essa autorização devolve o destino e modelo uma vez.

O retorno e os recibos da Meta seguem `/api/v1/integrations/n8n/events`.
Se um recibo chegar antes de o resultado cadastrar o identificador externo,
o CRM pode guardá-lo e reconciliá-lo na confirmação de envio. A versão 1.0
continua aceita apenas para resultados vinculados a tentativas já registradas.
Reimporte o workflow gerado na versão 1.1 antes do canário.

Conte tentativas no ledger com o estado da mesma mensagem. Separe aceitação,
entrega, leitura, falha ou resultado desconhecido. Uma resposta inbound e
um pedido confirmado são marcos distintos de conversão. O desaparecimento
da aba pode ser consequência do próprio envio automático.

Para interromper a operação, desligue a flag e o workflow. Preserve o
ledger. Resultado desconhecido fica retido para reconciliação, e nenhuma
autorização do mesmo ciclo e etapa é devolvida uma segunda vez. A tentativa
iniciada no transporte pode receber confirmação tardia.
