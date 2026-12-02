# ADR 105 — Painel em 30 dias corridos

Decisão do proprietário em 02/12/2026. Supersede o período "mês civil" dos
itens 1 e 2 da [ADR 096](096-painel-comercial-do-administrador.md); o restante
dela continua valendo.

1. Os períodos do Painel e do Desempenho da equipe são Hoje, 7 dias e 30 dias.
   "30 dias" são os últimos 30 dias em São Paulo, hoje incluído, e é o recorte
   padrão do Painel. O mês civil sai da interface.
2. A variação de 30 dias segue a de sete dias: compara os 29 dias completos
   até ontem com os 29 precedentes.
3. As APIs de pedidos e do dashboard aceitam `period=30dias`. `period=mes`
   continua aceito para a carteira e para links antigos; na interface,
   `?periodo=mes` abre 30 dias.

[PNL-02 e PNL-05](../../.specs/features/crm-mvp/spec.md)
