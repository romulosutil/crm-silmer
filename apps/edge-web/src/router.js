import { h } from 'vue';
import { createRouter, createWebHistory } from 'vue-router';
import { performanceTitle } from './lib/assistant-performance.js';
import { captureOlistCallback } from './lib/olist-callback.js';
import { loadRoute } from './lib/route-loader.js';
import MelhorEnvioView from './views/MelhorEnvioView.vue';
const AccountView = loadRoute(
  'AccountView',
  () => import('./views/AccountView.vue'),
);
const AssistantPerformanceView = loadRoute(
  'AssistantPerformanceView',
  () => import('./views/AssistantPerformanceView.vue'),
);
const ClientsView = loadRoute(
  'ClientsView',
  () => import('./views/ClientsView.vue'),
);
const DashboardView = loadRoute(
  'DashboardView',
  () => import('./views/DashboardView.vue'),
);
const HealthErrorsView = loadRoute(
  'HealthErrorsView',
  () => import('./views/HealthErrorsView.vue'),
);
const InboxView = loadRoute('InboxView', () => import('./views/InboxView.vue'));
const OlistView = loadRoute('OlistView', () => import('./views/OlistView.vue'));
const OrdersView = loadRoute(
  'OrdersView',
  () => import('./views/OrdersView.vue'),
);
const OrderView = loadRoute('OrderView', () => import('./views/OrderView.vue'));
const PublicPaymentView = loadRoute(
  'PublicPaymentView',
  () => import('./views/PublicPaymentView.vue'),
);
const TeamPerformanceView = loadRoute(
  'TeamPerformanceView',
  () => import('./views/TeamPerformanceView.vue'),
);
const UsersView = loadRoute('UsersView', () => import('./views/UsersView.vue'));

const PublicRoute = { name: 'PublicRoute', render: () => h('span') };

// Sanitize before createWebHistory snapshots the initial URL and before the
// shell starts any session requests or telemetry.
captureOlistCallback();
export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', component: PublicRoute, meta: { title: 'Acesso' } },
    {
      path: '/dashboard',
      component: DashboardView,
      meta: { title: 'Dashboard', viewKey: 'dashboard' },
    },
    {
      // AGENTE-OBS-01: opened from the agent's card, the manager's question.
      path: '/dashboard/agente',
      component: AssistantPerformanceView,
      meta: { requiresAdmin: true, title: performanceTitle() },
    },
    {
      // PERF-07 / MET-12: the whole team is the manager's; a seller who
      // opens the address goes back to the Dashboard (App.vue guard), where
      // "Seu resultado" shows only their own line.
      path: '/dashboard/equipe',
      component: TeamPerformanceView,
      meta: { requiresAdmin: true, title: 'Desempenho da equipe' },
    },
    {
      // Deep link to one conversation (Pedido, Clientes and Dashboard open it
      // directly). `viewKey` keeps one InboxView alive while the reader moves
      // between conversations, so the list, filters and search survive.
      path: '/inbox/:conversationId?',
      component: InboxView,
      props: (route) => ({
        conversationId: String(route.params.conversationId ?? ''),
      }),
      meta: { title: 'Caixa de Entrada', viewKey: 'inbox' },
    },
    {
      path: '/handoffs',
      redirect: '/inbox',
    },
    {
      path: '/pedidos',
      component: OrdersView,
      // PED-02: the filters live in the query. `viewKey` keeps the list alive
      // while they change; the view follows a link that names another filter.
      meta: { title: 'Pedidos', viewKey: 'pedidos' },
    },
    {
      // PGE-01: two ways in — the list and the conversation drawer. The
      // drawer passes the conversation it came from so the trail can name it.
      path: '/pedidos/:orderId',
      component: OrderView,
      props: (route) => ({
        fromConversationId: String(route.query.conversa ?? ''),
        fromClientId: String(route.query.cliente ?? ''),
        orderId: String(route.params.orderId ?? ''),
      }),
      meta: { title: 'Pedido' },
    },
    {
      path: '/clientes/:clientId?',
      component: ClientsView,
      props: (route) => ({ selectedId: String(route.params.clientId ?? '') }),
      meta: { title: 'Clientes' },
    },
    {
      path: '/meus-clientes/:clientId?',
      component: ClientsView,
      props: (route) => ({
        selectedId: String(route.params.clientId ?? ''),
        mine: true,
      }),
      meta: { title: 'Meus clientes', viewKey: 'meus-clientes' },
    },
    {
      path: '/melhor-envio',
      component: MelhorEnvioView,
      meta: {
        requiresAdmin: true,
        title: 'Melhor Envio',
        viewKey: 'melhor-envio',
      },
    },
    {
      path: '/olist',
      component: OlistView,
      meta: { requiresOlist: true, title: 'Olist', viewKey: 'olist' },
    },
    {
      path: '/usuarios',
      component: UsersView,
      meta: { requiresAdmin: true, title: 'Usuários' },
    },
    {
      path: '/saude-erros',
      component: HealthErrorsView,
      meta: { requiresHealthErrors: true, title: 'Saúde e erros' },
    },
    { path: '/conta', component: AccountView, meta: { title: 'Conta' } },
    {
      // RFC 074 (LPC-02): the customer's payment page. `public` tells the
      // shell to render it alone: no session request, no login redirect.
      path: '/pagar/:token',
      component: PublicPaymentView,
      props: (route) => ({ token: String(route.params.token ?? '') }),
      meta: { public: true, title: 'Pagamento' },
    },
    { path: '/:pathMatch(.*)*', redirect: '/dashboard' },
  ],
});
