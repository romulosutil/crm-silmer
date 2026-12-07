import assert from 'node:assert/strict';
import {
  createCipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { createApi } from '../apps/api/src/app.js';
import { createOlistApiRuntime } from '../apps/api/src/olist-runtime.js';
import { buildOlistPreviewPlan } from '../apps/api/src/olist-preview-plan.js';
import {
  loadMigrations,
  migrate,
  withTransaction,
} from '../modules/database/src/index.js';
import { authorize } from '../modules/identity-access/src/index.js';
import {
  encryptContactDetails,
  encryptContactRegistration,
} from '../modules/contacts/src/index.js';
import {
  createSizePricing,
  createStoreOrderService,
  PostgresOrderRepository,
  orderSourceView,
  reviewSizePricingSubtotal,
} from '../modules/orders/src/index.js';
import { encryptJson } from '../modules/orders/src/adapters/envelope.js';
import { renderOrderFicha } from '../modules/orders/src/print/index.js';
import {
  EMPTY_OLIST_SETTINGS,
  captureOlistExistingBuyer,
  identityHash,
  olistConfiguration,
  open,
  seal,
} from '../modules/olist/src/index.js';
import { syntheticArtwork, syntheticItems } from './fixtures/order-items.js';
import { STORE_NOW, storeOrderBody } from './fixtures/store-order.js';

const connectionString = process.env.TEST_DATABASE_URL;
const NOW = new Date('2026-11-06T12:00:00.000Z');
const ORDER_KEY = Buffer.alloc(32, 71);
const CONTACT_KEY = Buffer.alloc(32, 72);
const environment = {
  APP_ORIGIN: 'https://crm.example.test',
  OLIST_ENABLED: 'true',
  OLIST_CLIENT_ID: 'synthetic-preview-app',
  OLIST_CLIENT_SECRET: 'synthetic-preview-secret',
  OLIST_REDIRECT_URI: 'https://crm.example.test/olist',
  OLIST_EXPECTED_ACCOUNT_DOCUMENT: '12345678000199',
  OLIST_ENVELOPE_KEY: Buffer.alloc(32, 73).toString('base64'),
  OLIST_IDENTITY_HMAC_KEY: Buffer.alloc(32, 74).toString('base64'),
  IDEMPOTENCY_ENVELOPE_KEY: Buffer.alloc(32, 75).toString('base64url'),
  N8N_INTEGRATION_ENVELOPE_KEY: ORDER_KEY.toString('base64'),
  CONTACT_IDENTITY_ENVELOPE_KEY: CONTACT_KEY.toString('base64'),
};
const settings = {
  ...EMPTY_OLIST_SETTINGS,
  sellerId: 11,
  operationNatureId: 12,
  warehouseId: 13,
  paymentMethodId: 14,
  originId: 15,
  paymentTerms: '30 dias',
  paymentDueOn: '2026-11-30',
  productFiscal: { ncm: '61091000', origin: 0, unit: 'UN' },
};
const registration = {
  personType: /** @type {const} */ ('individual'),
  instagram: null,
  stateRegistration: null,
  complement: null,
  document: '52998224725',
  legalName: 'Comprador Sintético',
  postalCode: '29010000',
  city: 'Vitória',
  state: 'ES',
  street: 'Rua de Teste',
  district: 'Centro',
  number: '12',
};
const hash = (/** @type {string} */ value) =>
  createHash('sha256').update(value).digest('hex');

if (!connectionString)
  test(
    'OLIST-T06 PostgreSQL preview requires TEST_DATABASE_URL',
    { skip: true },
    () => {},
  );
else
  test('OLIST-T06: complete read-only preview fences source, identity, permission and expiry', async (t) => {
    assert.match(
      new URL(connectionString).pathname.slice(1),
      /^crm_silmer_test(?:_[a-z0-9_]+)?$/u,
      'Only the dedicated synthetic database may be reset',
    );
    const pool = new Pool({ connectionString, max: 8 });
    const database = {
      query: pool.query.bind(pool),
      transaction: (/** @type {any} */ work) => withTransaction(pool, work),
    };
    const config = olistConfiguration(environment);
    try {
      await pool.query('DROP SCHEMA IF EXISTS crm_meta CASCADE');
      await pool.query('DROP SCHEMA IF EXISTS crm CASCADE');
      await migrate(pool, { migrations: await loadMigrations() });
      /** @param {{status?:string,subtotal?:number,legacy?:boolean,missingSeller?:boolean,expiredAccess?:boolean,perOrderDue?:boolean,manualFiscal?:boolean,minimalBuyer?:boolean,erpOwned?:boolean,partialBuyer?:boolean,pilotRoles?:string[],changeDuringFetch?:()=>Promise<void>}} [patch] */
      async function fixture(patch = {}) {
        await pool.query('TRUNCATE crm.olist_accounts CASCADE');
        let accountSettings = patch.perOrderDue
          ? { ...settings, paymentDuePolicy: 'per_order', paymentDueOn: null }
          : settings;
        if (patch.manualFiscal)
          accountSettings = {
            ...accountSettings,
            productFiscal: /** @type {any} */ (null),
          };
        if (patch.minimalBuyer || patch.erpOwned)
          accountSettings = /** @type {any} */ ({
            ...settings,
            paymentDuePolicy: 'erp',
            paymentDueOn: null,
            paymentMethodId: null,
            receivingMethodId: null,
            paymentTerms: null,
            productFiscal: null,
          });
        let current = new Date(NOW);
        /** @type {Record<string,any>} */
        const actors = {};
        for (const [role, functionName, enabled, admin] of [
          ['owner', 'Vendedor', false, false],
          // OLC-02: an enabled seller that is not the owner operates the send.
          ['seller', 'Vendedor', true, false],
          // The checkbox never grants an enabled Financeiro a new send.
          ['finance', 'Financeiro', true, false],
          ['admin', 'Vendedor', false, true],
        ]) {
          const id = `preview-${role}-${randomUUID()}`,
            token = randomUUID();
          await pool.query(
            "INSERT INTO crm.users(id,email,name,password_hash,olist_enabled,olist_authorization_version) VALUES($1,$2,'Conta sintética','$argon2id$synthetic',$3,$4)",
            [id, id + '@example.test', enabled, enabled ? 1 : 0],
          );
          await pool.query(
            'INSERT INTO crm.user_functions(user_id,function_name) VALUES($1,$2)',
            [id, functionName],
          );
          if (admin)
            await pool.query(
              "INSERT INTO crm.user_capabilities(user_id,capability) VALUES($1,'COMMERCIAL_ADMIN')",
              [id],
            );
          await pool.query(
            'INSERT INTO crm.sessions(token_hash,user_id,csrf_hash,created_at,last_seen_at,absolute_expires_at) VALUES($1,$2,$3,$4,$4,$5)',
            [
              hash(token),
              id,
              hash('synthetic-csrf'),
              NOW,
              new Date(NOW.getTime() + 86400000),
            ],
          );
          actors[/** @type {string} */ (role)] = {
            actor: {
              id,
              kind: 'human',
              functionName,
              olistEnabled: enabled,
              olistAuthorizationVersion: enabled ? 1 : 0,
              capabilities: admin ? ['COMMERCIAL_ADMIN'] : [],
            },
            token,
            sessionBinding: hash(token),
            correlationId: 'synthetic-preview',
          };
        }
        await pool.query(
          'INSERT INTO crm.olist_accounts(account_key) VALUES($1)',
          [config.accountKey],
        );
        await pool.query(
          'INSERT INTO crm.olist_settings(account_key,version,settings_envelope) VALUES($1,1,$2::jsonb)',
          [
            config.accountKey,
            JSON.stringify(
              seal(
                accountSettings,
                config.envelopeKey,
                'settings',
                config.accountKey,
                'central',
              ),
            ),
          ],
        );
        await pool.query(
          'INSERT INTO crm.olist_connections(context_key,account_key,version,generation,token_envelope,expires_at) VALUES($1,$2,1,1,$3::jsonb,$4)',
          [
            config.contextKey,
            config.accountKey,
            JSON.stringify(
              seal(
                {
                  accessToken: 'synthetic-access',
                  refreshToken: 'synthetic-refresh',
                },
                config.envelopeKey,
                'tokens',
                config.accountKey,
                config.contextKey,
              ),
            ),
            new Date(NOW.getTime() + (patch.expiredAccess ? -1000 : 3600000)),
          ],
        );
        const orderId = randomUUID(),
          contactId = randomUUID();
        await pool.query(
          'INSERT INTO crm.contacts(id,display_name,contact_details_envelope,registration_envelope,created_at,updated_at) VALUES($1,$2,$3::jsonb,$4::jsonb,$5,$5)',
          [
            contactId,
            'Comprador Sintético',
            JSON.stringify(
              encryptContactDetails(
                { phone: '5511999990000', email: 'buyer@example.test' },
                CONTACT_KEY,
              ),
            ),
            patch.minimalBuyer
              ? null
              : JSON.stringify(
                  encryptContactRegistration(
                    patch.partialBuyer
                      ? { ...registration, postalCode: null, number: null }
                      : registration,
                    CONTACT_KEY,
                  ),
                ),
            NOW,
          ],
        );
        const item = syntheticItems()[0];
        item.grade = [{ tamanho: 'M', quantidade: 3 }];
        delete item.publico;
        let groups = createSizePricing([[{ size: 'M', quantity: 3 }]]);
        groups = reviewSizePricingSubtotal(
          groups,
          groups[0].id,
          groups[0].lines[0].id,
          patch.subtotal ?? 600,
        );
        const ficha = {
          summary: {
            cliente: 'Comprador Sintético',
            telefone: '5511999990000',
            nome: null,
            data_entrega_confirmada: '2026-11-20',
          },
          items: [item],
          artwork: syntheticArtwork(),
          observations: ['INTERNAL_SENTINEL'],
          serviceData: { secret: 'CONVERSATION_SENTINEL' },
          ...(patch.legacy ? {} : { sizePricing: groups }),
        };
        const orderStatus = patch.status ?? 'confirmado';
        await pool.query(
          `WITH n AS(SELECT nextval('crm.order_number_seq') v) INSERT INTO crm.orders(id,number_sequence,number,conversation_id,contact_id,manual_owner_id,manual_create_key,status,fab_code,ficha_envelope,total_pieces,missing_fields,final_amount_cents,payment_condition,order_date,confirmed_at,confirmed_by,created_by_kind,created_by,created_at,updated_at) SELECT $1,v,lpad(v::text,2,'0')||'-CRM',NULL,$2,$3,$4,$5,'SYNTHETIC',$6::jsonb,3,'{}',$7,'pix',CASE WHEN $5='confirmado' THEN '2026-11-06'::date ELSE NULL END,$8,$9,'user',$3,$10,$10 FROM n`,
          [
            orderId,
            contactId,
            actors.owner.actor.id,
            randomUUID(),
            orderStatus,
            JSON.stringify(
              encryptJson(ficha, `order-ficha:${orderId}`, ORDER_KEY),
            ),
            patch.subtotal ?? 600,
            orderStatus === 'confirmado' ? NOW : null,
            orderStatus === 'confirmado' ? actors.owner.actor.id : null,
            NOW,
          ],
        );
        const source = {
          order: {
            id: orderId,
            status: orderStatus,
            origin: 'atendimento',
            ficha,
            finalAmountCents: patch.subtotal ?? 600,
            paymentCondition: 'pix',
            orderDate: orderStatus === 'confirmado' ? '2026-11-06' : null,
          },
          sourceRevision: 0,
          issues: [],
        };
        const plan = buildOlistPreviewPlan({
          source: {
            ...source,
            order: {
              ...source.order,
              status: 'confirmado',
              orderDate: '2026-11-06',
            },
          },
          buyer: {
            name: 'Comprador Sintético',
            phone: '5511999990000',
            email: 'buyer@example.test',
            registration,
          },
          settings,
          now: NOW,
        });
        /** @type {Map<string,any>} */
        const responses = new Map([
          [
            '/vendedores',
            {
              itens: [
                {
                  id: patch.missingSeller ? 999 : 11,
                  nome: 'Vendedor sintético',
                },
              ],
              paginacao: { offset: 0, total: 1, limit: 50 },
            },
          ],
          ['/depositos', [{ id: 13, nome: 'Depósito sintético' }]],
          [
            '/formas-pagamento',
            {
              itens: [{ id: 14, nome: 'Pagamento sintético' }],
              paginacao: { offset: 0, total: 1, limit: 50 },
            },
          ],
          [
            '/contatos/101',
            {
              id: 101,
              ...plan.customer,
            },
          ],
        ]);
        if (patch.minimalBuyer) {
          responses.set('/contatos', {
            itens: [{ id: 101 }],
            paginacao: { offset: 0, total: 1, limit: 100 },
          });
          responses.set('/contatos/101', {
            id: 101,
            nome: 'Comprador Sintético',
            celular: '5511999990000',
            situacao: 'A',
          });
        }
        await pool.query(
          "INSERT INTO crm.olist_resources(id,account_key,kind,identity_hash,reference,state,remote_id) VALUES($1,$2,'customer',$3,$4,'confirmed','101')",
          [
            randomUUID(),
            config.accountKey,
            identityHash(config.hmacKey, 'customer', [
              config.accountKey,
              registration.document,
            ]),
            'CRM-' + randomUUID(),
          ],
        );
        for (const [i, group] of plan.commercial.groups.entries()) {
          const productId = randomUUID(),
            parent = 201 + i * 10,
            variation = parent + 1;
          const identity = [
            'garment',
            'color',
            'fabric',
            'application',
            'collar',
            'audience',
          ].map((key) =>
            group.attributes[key].normalize('NFC').toLocaleLowerCase('pt-BR'),
          );
          await pool.query(
            "INSERT INTO crm.olist_resources(id,account_key,kind,identity_hash,reference,state,remote_id) VALUES($1,$2,'product',$3,$4,'confirmed',$5)",
            [
              productId,
              config.accountKey,
              identityHash(config.hmacKey, 'product', [
                config.accountKey,
                identity,
              ]),
              'CRM-P-' +
                identityHash(config.hmacKey, 'product', [
                  config.accountKey,
                  identity,
                ]),
              String(parent),
            ],
          );
          const size = group.lines[0].size;
          await pool.query(
            "INSERT INTO crm.olist_resources(id,account_key,kind,identity_hash,reference,parent_id,state,remote_id) VALUES($1,$2,'variation',$3,$4,$5,'confirmed',$6)",
            [
              randomUUID(),
              config.accountKey,
              identityHash(config.hmacKey, 'variation', [
                config.accountKey,
                [productId, size.normalize('NFC').toLocaleLowerCase('pt-BR')],
              ]),
              'CRM-' + randomUUID(),
              productId,
              String(variation),
            ],
          );
          responses.set('/produtos/' + parent, {
            id: parent,
            tipo: 'V',
            ncm: settings.productFiscal.ncm,
            origem: settings.productFiscal.origin,
            unidade: settings.productFiscal.unit,
            situacao: 'A',
            sku:
              'CRM-P-' +
              identityHash(config.hmacKey, 'product', [
                config.accountKey,
                identity,
              ]),
            descricao: [
              'garment',
              'color',
              'fabric',
              'application',
              'collar',
              'audience',
            ]
              .map((key) => group.attributes[key])
              .filter((value) => value !== '')
              .join(' | '),
            variacoes: [
              {
                id: variation,
                sku: 'SYNTHETIC-M',
                grade: [{ chave: 'Tamanho', valor: size }],
              },
            ],
          });
          responses.set('/produtos/' + variation, {
            id: variation,
            sku: 'SYNTHETIC-M',
            tipoVariacao: 'V',
            situacao: 'A',
            produtoPai: { id: parent },
          });
        }
        /** @type {{url:string,method:string}[]} */
        const calls = [];
        let changed = false;
        const fetcher = /** @type {typeof fetch} */ (
          async (url, init) => {
            calls.push({ url: String(url), method: init?.method ?? 'GET' });
            if (
              patch.expiredAccess &&
              String(url).endsWith('/protocol/openid-connect/token')
            ) {
              assert.equal(init?.method, 'POST');
              return new globalThis.Response(
                JSON.stringify({
                  access_token: 'synthetic-renewed',
                  refresh_token: 'synthetic-renewed-refresh',
                  expires_in: 3600,
                }),
                { headers: { 'content-type': 'application/json' } },
              );
            }
            if (patch.expiredAccess && String(url).endsWith('/info'))
              return new globalThis.Response(
                JSON.stringify({ cpfCnpj: config.expectedDocument }),
                { headers: { 'content-type': 'application/json' } },
              );
            if (patch.changeDuringFetch && !changed) {
              changed = true;
              await patch.changeDuringFetch();
            }
            const path = new URL(String(url)).pathname.replace(
              '/public-api/v3',
              '',
            );
            const body = responses.get(path);
            assert.ok(body, 'Unexpected synthetic ERP request: ' + path);
            return new globalThis.Response(JSON.stringify(body), {
              headers: { 'content-type': 'application/json' },
            });
          }
        );
        /** @param {any} input @param {boolean} write */
        const authenticate = (input, write) => {
          const user = Object.values(actors).find((actor) =>
            String(input.cookie ?? '')
              .split(';')
              .some((part) => part.trim() === 'crm_session=' + actor.token),
          );
          if (!user || input.authorization !== undefined)
            throw Object.assign(new Error('FORBIDDEN'), {
              code: 'FORBIDDEN',
              statusCode: 403,
            });
          if (
            write &&
            (input.origin !== environment.APP_ORIGIN ||
              input.csrfToken !== 'synthetic-csrf')
          )
            throw Object.assign(new Error('CSRF_INVALID'), {
              code: 'CSRF_INVALID',
              statusCode: 403,
            });
          authorize(user.actor, input.action);
          return { actor: user.actor };
        };
        const runtime = createOlistApiRuntime(database, {
          environment: {
            ...environment,
            ...(patch.expiredAccess ||
            patch.perOrderDue ||
            patch.manualFiscal ||
            patch.minimalBuyer ||
            patch.erpOwned ||
            patch.partialBuyer
              ? { OLIST_PILOT_USER_IDS: actors.seller.actor.id }
              : {}),
            ...(patch.pilotRoles
              ? {
                  OLIST_PILOT_USER_IDS: patch.pilotRoles
                    .map((role) => actors[role].actor.id)
                    .join(','),
                }
              : {}),
          },
          access: {
            authorizeRead: async (/** @type {any} */ input) =>
              authenticate(input, false),
            authorizeWrite: async (/** @type {any} */ input) =>
              authenticate(input, true),
          },
          fetch: fetcher,
          clock: () => current,
        });
        return {
          actors,
          runtime,
          calls,
          responses,
          orderId,
          contactId,
          ficha,
          setClock: (/** @type {Date} */ value) => {
            current = value;
          },
          input: { ...actors.seller, orderId },
        };
      }
      /** Same derivation as the runtime's receipt entity (actor, session, order).
       * @param {any} input */
      function previewEntity(input) {
        return identityHash(config.hmacKey, 'preview-entity', [
          input.actor.id,
          input.sessionBinding,
          input.orderId,
        ]);
      }
      /** Re-seal a real receipt after changing it, as a token issued under
       * the previous rules would have been sealed by this same server.
       * @param {any} input @param {string|null} token @param {(receipt:any)=>void} change @param {any} [target] */
      function reseal(input, token, change, target = input) {
        const receipt = open(
          JSON.parse(Buffer.from(String(token), 'base64url').toString()),
          config.envelopeKey,
          'preview',
          config.accountKey,
          previewEntity(input),
        );
        change(receipt);
        return Buffer.from(
          JSON.stringify(
            seal(
              receipt,
              config.envelopeKey,
              'preview',
              config.accountKey,
              previewEntity(target),
            ),
          ),
        ).toString('base64url');
      }
      async function counts() {
        const result = [];
        for (const table of [
          'olist_resources',
          'olist_exports',
          'olist_attempts',
          'olist_events',
          'outbox_jobs',
          'idempotency_records',
        ])
          result.push(
            Number(
              (await pool.query('SELECT count(*) AS n FROM crm.' + table))
                .rows[0].n,
            ),
          );
        return result;
      }
      await t.test(
        'T17 absent central fiscal permits an explicit deferred marker while older manual receipts remain frozen',
        async () => {
          const f = await fixture({ manualFiscal: true });
          await pool.query(
            'UPDATE crm.olist_accounts SET creation_enabled=true,recovery_required=false WHERE account_key=$1',
            [config.accountKey],
          );
          assert.equal(
            (await f.runtime.project(f.input)).productFiscalRequired,
            false,
          );
          assert.equal(
            (
              await f.runtime.project({
                ...f.actors.admin,
                orderId: f.orderId,
                action: 'order.read',
              })
            ).productFiscalRequired,
            false,
          );
          const missing = await f.runtime.preview(f.input);
          assert.equal(missing.eligible, true, JSON.stringify(missing.issues));
          assert.equal(missing.productFiscalDeferred, true);
          assert.equal(missing.productFiscal, null);
          for (const productFiscal of [
            null,
            undefined,
            {},
            { ...settings.productFiscal, origin: '0' },
            { ...settings.productFiscal, unit: '' },
          ])
            await assert.rejects(
              f.runtime.preview({ ...f.input, productFiscal }),
              {
                code:
                  productFiscal === null || productFiscal === undefined
                    ? 'INVALID_REQUEST'
                    : 'OLIST_PRODUCT_FISCAL_REQUIRED',
              },
            );
          const preview = await f.runtime.preview({
            ...f.input,
            productFiscal: settings.productFiscal,
          });
          assert.equal(preview.eligible, true, JSON.stringify(preview.issues));
          assert.equal(preview.productFiscalRequired, false);
          assert.deepEqual(preview.productFiscal, settings.productFiscal);
          const command = {
            ...f.input,
            previewToken: preview.previewToken,
            idempotencyKey: 'manual-fiscal-export',
          };
          assert.equal((await f.runtime.checkPreview(command)).valid, true);
          await assert.rejects(
            f.runtime.checkPreview({
              ...command,
              productFiscal: settings.productFiscal,
            }),
            { code: 'INVALID_REQUEST' },
          );
          const accepted = await f.runtime.exportOrder(command);
          const row = (
            await pool.query(
              'SELECT snapshot_envelope FROM crm.olist_exports WHERE id=$1',
              [accepted.operationId],
            )
          ).rows[0];
          const frozen = open(
            row.snapshot_envelope,
            config.envelopeKey,
            'export-snapshot',
            config.accountKey,
            accepted.operationId,
          );
          assert.equal(frozen.settings.productFiscal, null);
          assert.deepEqual(frozen.productFiscal, settings.productFiscal);
          assert.deepEqual(await f.runtime.exportOrder(command), accepted);
          await assert.rejects(
            f.runtime.exportOrder({
              ...command,
              productFiscal: settings.productFiscal,
            }),
            { code: 'INVALID_REQUEST' },
          );
          assert.equal(
            (await f.runtime.status(f.actors.admin)).settings.productFiscal,
            null,
          );
        },
      );
      await t.test(
        'ADR 082 an empty or partial registration blocks the new send per field, with no ERP buyer lookup, while the Order still prints',
        async () => {
          const required = [
            'personType',
            'document',
            'legalName',
            'postalCode',
            'city',
            'state',
            'street',
            'district',
            'number',
          ];
          for (const [patch, missing] of /** @type {[any, string[]][]} */ ([
            [{ minimalBuyer: true }, required],
            [{ erpOwned: true, partialBuyer: true }, ['postalCode', 'number']],
          ])) {
            const f = await fixture({ ...patch, status: 'confirmado' });
            await pool.query(
              'UPDATE crm.olist_accounts SET creation_enabled=true,recovery_required=false WHERE account_key=$1',
              [config.accountKey],
            );
            const before = await counts();
            const preview = await f.runtime.preview(f.input);
            assert.equal(preview.eligible, false);
            assert.equal(preview.previewToken, null);
            assert.equal(preview.expiresAt, null);
            assert.equal(preview.buyerSource, null);
            assert.equal(preview.customer, null);
            assert.equal(preview.registrations, null);
            assert.deepEqual(
              preview.issues
                .map(
                  (/** @type {any} */ entry) => entry.code + ':' + entry.field,
                )
                .sort(),
              missing
                .map((key) => 'OLIST_BUYER_REQUIRED:buyer.registration.' + key)
                .sort(),
            );
            // Name and phone are present and an ERP contact would match them:
            // the lookup is simply never attempted for a new send.
            assert.equal(
              f.calls.some((entry) =>
                new URL(entry.url).pathname.includes('/contatos'),
              ),
              false,
            );
            assert.equal(
              f.calls.some((entry) => entry.method !== 'GET'),
              false,
            );
            assert.deepEqual(await counts(), before);
            // The same confirmed Order keeps its ficha: no Olist gate there.
            const order = await new PostgresOrderRepository({
              database,
              envelopeKey: ORDER_KEY,
            }).findById(f.orderId);
            assert.equal(order?.status, 'confirmado');
            assert.ok(
              renderOrderFicha(/** @type {any} */ (order)).length > 1000,
            );
          }
        },
      );
      await t.test(
        'ADR 082 a complete registration with ERP-owned payment and deferred fiscal freezes the fiscal customer and no ERP reference',
        async () => {
          const f = await fixture({ erpOwned: true });
          await pool.query(
            'UPDATE crm.olist_accounts SET creation_enabled=true,recovery_required=false WHERE account_key=$1',
            [config.accountKey],
          );
          const before = await counts();
          const preview = await f.runtime.preview(f.input);
          assert.equal(preview.eligible, true, JSON.stringify(preview.issues));
          assert.equal(preview.paymentDuePolicy, 'erp');
          assert.equal(preview.commercial.paymentDueOn, null);
          assert.equal(preview.productFiscal, null);
          assert.equal(preview.productFiscalDeferred, true);
          assert.equal(preview.buyerSource, null);
          assert.equal(preview.registrations?.customer.action, 'reuse');
          assert.equal(preview.customer?.documentSuffix?.length, 4);
          assert.deepEqual(await counts(), before);
          assert.ok(f.calls.every((entry) => entry.method === 'GET'));
          assert.equal(
            f.calls.some((entry) =>
              new URL(entry.url).pathname.endsWith('/formas-pagamento'),
            ),
            false,
          );
          const command = {
            ...f.input,
            previewToken: preview.previewToken,
            idempotencyKey: 'erp-owned-export',
          };
          assert.equal((await f.runtime.checkPreview(command)).valid, true);
          const accepted = await f.runtime.exportOrder(command);
          const row = (
            await pool.query(
              'SELECT snapshot_envelope FROM crm.olist_exports WHERE id=$1',
              [accepted.operationId],
            )
          ).rows[0];
          const frozen = open(
            row.snapshot_envelope,
            config.envelopeKey,
            'export-snapshot',
            config.accountKey,
            accepted.operationId,
          );
          assert.equal(frozen.buyerSource, null);
          assert.equal(frozen.customer.situacao, 'B');
          assert.equal(typeof frozen.customer.cpfCnpj, 'string');
          assert.equal(typeof frozen.customer.endereco.cep, 'string');
          assert.equal(frozen.productFiscal, null);
          assert.equal(frozen.productFiscalDeferred, true);
          assert.equal(frozen.settings.paymentDuePolicy, 'erp');
          assert.equal(frozen.settings.paymentMethodId, null);
          assert.equal(frozen.commercial.paymentDueOn, null);
          assert.deepEqual(await f.runtime.exportOrder(command), accepted);
          for (const extra of [
            { buyerSource: { mode: 'erp-existing-v1', remoteId: '101' } },
            { productFiscalDeferred: false },
            { paymentDueOn: '2026-12-01' },
            { productFiscal: settings.productFiscal },
          ]) {
            await assert.rejects(
              f.runtime.exportOrder({ ...command, ...extra }),
              { code: 'INVALID_REQUEST' },
            );
            await assert.rejects(
              f.runtime.checkPreview({ ...command, ...extra }),
              { code: 'INVALID_REQUEST' },
            );
          }
          assert.equal(
            (await f.runtime.status(f.actors.admin)).settings.productFiscal,
            null,
          );
        },
      );
      await t.test(
        'ADR 082 a receipt issued under the previous rules is refused at acceptance with no reservation or job',
        async () => {
          const captured = captureOlistExistingBuyer({
            config,
            buyer: { name: 'Comprador Sintético', phone: '5511999990000' },
            contact: {
              id: 101,
              nome: 'Comprador Sintético',
              celular: '5511999990000',
              situacao: 'A',
            },
          });
          const partial = JSON.stringify(
            encryptContactRegistration(
              { ...registration, postalCode: null, number: null },
              CONTACT_KEY,
            ),
          );
          /** @type {[string,(receipt:any)=>void,string|null|undefined][]} */
          const cases = [
            // ADR 072/081 receipt: ERP buyer by name and phone, empty registration.
            [
              'erp-reference-empty',
              (receipt) => {
                receipt.customer = captured.customer;
                receipt.buyerSource = captured.buyerSource;
                receipt.binding.buyerSourceDigest = captured.buyerSource.digest;
              },
              null,
            ],
            // ADR 081 receipt: the same reference over a partial registration.
            [
              'erp-reference-partial',
              (receipt) => {
                receipt.customer = captured.customer;
                receipt.buyerSource = captured.buyerSource;
                receipt.binding.buyerSourceDigest = captured.buyerSource.digest;
              },
              partial,
            ],
            // No reference, but a customer that is not the fiscal payload.
            [
              'minimal-customer',
              (receipt) => {
                receipt.customer = captured.customer;
              },
              undefined,
            ],
            // A real receipt whose CURRENT buyer is now empty or partial.
            ['current-empty', () => undefined, null],
            ['current-partial', () => undefined, partial],
          ];
          for (const [name, change, envelope] of cases) {
            const f = await fixture({ erpOwned: true });
            await pool.query(
              'UPDATE crm.olist_accounts SET creation_enabled=true,recovery_required=false WHERE account_key=$1',
              [config.accountKey],
            );
            const preview = await f.runtime.preview(f.input);
            assert.equal(
              preview.eligible,
              true,
              JSON.stringify(preview.issues),
            );
            if (envelope !== undefined)
              await pool.query(
                'UPDATE crm.contacts SET registration_envelope=$2::jsonb,version=version+1 WHERE id=$1',
                [f.contactId, envelope],
              );
            const command = {
              ...f.input,
              previewToken: reseal(f.input, preview.previewToken, change),
              idempotencyKey: 'previous-rules-' + name,
            };
            const before = await counts();
            const calls = f.calls.length;
            await assert.rejects(
              f.runtime.checkPreview(command),
              { code: 'OLIST_CUSTOMER_INVALID', statusCode: 409 },
              name,
            );
            await assert.rejects(
              f.runtime.exportOrder(command),
              { code: 'OLIST_CUSTOMER_INVALID', statusCode: 409 },
              name,
            );
            assert.deepEqual(await counts(), before, name);
            assert.equal(f.calls.length, calls, name);
          }
        },
      );
      await t.test(
        'T17 buyer identity, fiscal and payment policies remain fenced before the first export',
        async () => {
          for (const change of ['identity', 'fiscal', 'payment']) {
            const f = await fixture({ erpOwned: true });
            await pool.query(
              'UPDATE crm.olist_accounts SET creation_enabled=true,recovery_required=false WHERE account_key=$1',
              [config.accountKey],
            );
            const preview = await f.runtime.preview(f.input);
            assert.equal(
              preview.eligible,
              true,
              JSON.stringify(preview.issues),
            );
            if (change === 'identity')
              await pool.query(
                "UPDATE crm.contacts SET display_name='Outro comprador sintético',version=version+1 WHERE id=$1",
                [f.contactId],
              );
            else {
              const central = {
                ...settings,
                paymentDuePolicy: 'erp',
                paymentDueOn: null,
                productFiscal: null,
              };
              const changed =
                change === 'fiscal'
                  ? { ...central, productFiscal: settings.productFiscal }
                  : {
                      ...central,
                      paymentDuePolicy: 'fixed_date',
                      paymentDueOn: '2026-12-01',
                    };
              await pool.query(
                'UPDATE crm.olist_settings SET settings_envelope=$2::jsonb,version=version+1 WHERE account_key=$1',
                [
                  config.accountKey,
                  JSON.stringify(
                    seal(
                      changed,
                      config.envelopeKey,
                      'settings',
                      config.accountKey,
                      'central',
                    ),
                  ),
                ],
              );
            }
            const command = {
              ...f.input,
              previewToken: preview.previewToken,
              idempotencyKey: 'stale-simple-' + change,
            };
            const before = await counts();
            await assert.rejects(f.runtime.checkPreview(command), {
              code: 'OLIST_PREVIEW_STALE',
            });
            await assert.rejects(f.runtime.exportOrder(command), {
              code: 'OLIST_PREVIEW_STALE',
            });
            assert.deepEqual(await counts(), before);
          }
        },
      );
      await t.test(
        'T17 central fiscal cannot be replaced and a new central policy invalidates a manual receipt',
        async () => {
          const central = await fixture();
          assert.equal(
            (await central.runtime.project(central.input))
              .productFiscalRequired,
            false,
          );
          await assert.rejects(
            central.runtime.preview({
              ...central.input,
              productFiscal: { ...settings.productFiscal, origin: 1 },
            }),
            { code: 'INVALID_REQUEST' },
          );
          await assert.rejects(
            central.runtime.preview({ ...central.input, productFiscal: null }),
            { code: 'INVALID_REQUEST' },
          );
          const f = await fixture({ manualFiscal: true });
          const preview = await f.runtime.preview({
            ...f.input,
            productFiscal: settings.productFiscal,
          });
          await pool.query(
            'UPDATE crm.olist_settings SET version=version+1,settings_envelope=$2::jsonb WHERE account_key=$1',
            [
              config.accountKey,
              JSON.stringify(
                seal(
                  {
                    ...settings,
                    productFiscal: { ...settings.productFiscal, origin: 1 },
                  },
                  config.envelopeKey,
                  'settings',
                  config.accountKey,
                  'central',
                ),
              ),
            ],
          );
          await assert.rejects(
            f.runtime.checkPreview({
              ...f.input,
              previewToken: preview.previewToken,
            }),
            { code: 'OLIST_PREVIEW_STALE' },
          );
        },
      );
      await t.test(
        'T17 per-order due day is receipt-bound, rejects replacement and freezes once in the queued snapshot',
        async () => {
          const f = await fixture({ perOrderDue: true });
          await pool.query(
            'UPDATE crm.olist_accounts SET creation_enabled=true,recovery_required=false WHERE account_key=$1',
            [config.accountKey],
          );
          assert.equal(
            (await f.runtime.project(f.input)).paymentDuePolicy,
            'per_order',
          );
          const missing = await f.runtime.preview(f.input);
          assert.equal(missing.eligible, false);
          assert.ok(
            missing.issues.some(
              (/** @type {any} */ issue) =>
                issue.code === 'OLIST_PAYMENT_DUE_REQUIRED',
            ),
          );
          assert.equal(f.calls.length, 0);
          const chosen = await f.runtime.preview({
            ...f.input,
            paymentDueOn: '2028-02-29',
          });
          assert.equal(chosen.eligible, true, JSON.stringify(chosen.issues));
          assert.equal(chosen.paymentDuePolicy, 'per_order');
          assert.equal(chosen.commercial.paymentDueOn, '2028-02-29');
          const different = await f.runtime.preview({
            ...f.input,
            paymentDueOn: '2028-03-01',
          });
          assert.equal(different.eligible, true);
          assert.equal(different.commercial.paymentDueOn, '2028-03-01');
          assert.notEqual(chosen.previewToken, different.previewToken);
          const command = {
            ...f.input,
            previewToken: chosen.previewToken,
            idempotencyKey: 'per-order-due-export',
          };
          assert.equal((await f.runtime.checkPreview(command)).valid, true);
          await assert.rejects(
            f.runtime.checkPreview({ ...command, paymentDueOn: '2028-03-01' }),
            { code: 'INVALID_REQUEST' },
          );
          await assert.rejects(
            f.runtime.exportOrder({ ...command, paymentDueOn: '2028-03-01' }),
            { code: 'INVALID_REQUEST' },
          );
          const accepted = await f.runtime.exportOrder(command);
          const saved = (
            await pool.query(
              'SELECT snapshot_envelope FROM crm.olist_exports WHERE id=$1',
              [accepted.operationId],
            )
          ).rows[0];
          const frozen = open(
            saved.snapshot_envelope,
            config.envelopeKey,
            'export-snapshot',
            config.accountKey,
            accepted.operationId,
          );
          assert.equal(frozen.settings.paymentDuePolicy, 'per_order');
          assert.equal(frozen.settings.paymentDueOn, null);
          assert.equal(frozen.commercial.paymentDueOn, '2028-02-29');
          assert.deepEqual(await f.runtime.exportOrder(command), accepted);
          await assert.rejects(
            f.runtime.exportOrder({
              ...command,
              previewToken: different.previewToken,
              idempotencyKey: 'different-due-export',
            }),
            { code: 'OLIST_EXPORT_CONFLICT' },
          );
          assert.equal(
            f.calls.filter((call) => call.method === 'POST').length,
            0,
          );
        },
      );
      await t.test(
        'T17 changing the central due policy/version invalidates an earlier per-order receipt',
        async () => {
          const f = await fixture({ perOrderDue: true });
          const chosen = await f.runtime.preview({
            ...f.input,
            paymentDueOn: '2028-02-29',
          });
          assert.equal(chosen.eligible, true);
          await pool.query(
            'UPDATE crm.olist_settings SET version=version+1,settings_envelope=$2::jsonb WHERE account_key=$1',
            [
              config.accountKey,
              JSON.stringify(
                seal(
                  { ...settings, paymentDuePolicy: 'fixed_date' },
                  config.envelopeKey,
                  'settings',
                  config.accountKey,
                  'central',
                ),
              ),
            ],
          );
          await assert.rejects(
            f.runtime.checkPreview({
              ...f.input,
              previewToken: chosen.previewToken,
            }),
            { code: 'OLIST_PREVIEW_STALE' },
          );
        },
      );
      await t.test(
        'OLIST-T17: expired access refreshes before the first preview receipt and keeps the enabled pilot usable',
        async () => {
          const f = await fixture({ expiredAccess: true });
          await pool.query(
            'UPDATE crm.olist_accounts SET creation_enabled=true,recovery_required=false WHERE account_key=$1',
            [config.accountKey],
          );
          const initial = await f.runtime.project(f.input);
          assert.equal(initial.creationEnabled, true);
          const preview = await f.runtime.preview(f.input);
          assert.equal(preview.eligible, true, JSON.stringify(preview.issues));
          assert.equal(preview.creationEnabled, true);
          assert.equal(
            f.calls.filter((call) => call.method === 'POST').length,
            1,
            'only one OAuth refresh, no entity/sale POST',
          );
          assert.ok(
            f.calls
              .find((call) => call.method === 'POST')
              ?.url.endsWith('/protocol/openid-connect/token'),
          );
          const checked = await f.runtime.checkPreview({
            ...f.input,
            previewToken: preview.previewToken,
          });
          assert.equal(checked.valid, true);
          assert.equal(checked.creationEnabled, true);
          const accepted = await f.runtime.exportOrder({
            ...f.input,
            previewToken: preview.previewToken,
            idempotencyKey: 'expired-access-export',
          });
          assert.equal(accepted.state, 'queued');
          assert.equal(
            f.calls.filter((call) => call.method === 'POST').length,
            1,
          );
        },
      );
      await t.test(
        'LIVENESS API reads wait briefly for a busy shared quota window instead of failing the request (preview)',
        async () => {
          const f = await fixture({ status: 'confirmado' });
          await pool.query(
            "INSERT INTO crm.olist_quotas(account_key,blocked_until) VALUES($1,now()+interval '1300 milliseconds') ON CONFLICT (account_key) DO UPDATE SET blocked_until=EXCLUDED.blocked_until",
            [config.accountKey],
          );
          const started = Date.now();
          const result = await f.runtime.preview(f.input);
          assert.equal(result.eligible, true, JSON.stringify(result.issues));
          assert.ok(
            Date.now() - started >= 900,
            'the request waited for quota',
          );
          assert.ok(Date.now() - started < 8000);
        },
      );

      await t.test(
        'OLC-01 confirmed orders are previewed without effects or private notes while pendente is blocked before HTTP',
        async () => {
          const pendingFixture = await fixture({ status: 'pendente' });
          const pendingBefore = await counts();
          const pendingPreview = await pendingFixture.runtime.preview(
            pendingFixture.input,
          );
          assert.equal(pendingPreview.eligible, false);
          assert.equal(pendingPreview.previewToken, null);
          assert.equal(pendingPreview.registrations, null);
          assert.equal(pendingPreview.creationEnabled, false);
          assert.ok(
            pendingPreview.issues.some((i) => i.code === 'ORDER_NOT_CONFIRMED'),
          );
          assert.equal(pendingFixture.calls.length, 0);
          assert.deepEqual(await counts(), pendingBefore);

          const f = await fixture({ status: 'confirmado' });
          const before = await counts();
          const preview = await f.runtime.preview(f.input);
          assert.equal(preview.eligible, true, JSON.stringify(preview.issues));
          assert.ok(preview.previewToken);
          assert.ok(preview.registrations);
          assert.equal(preview.creationEnabled, false);
          assert.equal(preview.commercial.totalCents, 600);
          assert.equal(
            preview.commercial.groups[0].lines[0].unitLexeme,
            '2.00',
          );
          assert.equal(preview.commercial.orderDate, '2026-11-06');
          assert.equal(preview.registrations.customer.action, 'reuse');
          assert.equal(
            preview.registrations.groups[0].lines[0].action,
            'reuse',
          );
          assert.doesNotMatch(
            JSON.stringify(preview),
            /INTERNAL_SENTINEL|CONVERSATION_SENTINEL|52998224725|buyer@example|Rua de Teste|artwork|observations|serviceData/,
          );
          const raw = Buffer.from(preview.previewToken, 'base64url').toString(
            'utf8',
          );
          assert.doesNotMatch(raw, /Comprador|529982|Rua de Teste/);
          assert.equal(
            (
              await f.runtime.checkPreview({
                ...f.input,
                previewToken: preview.previewToken,
              })
            ).valid,
            true,
          );
          assert.deepEqual(await counts(), before);
          assert.ok(f.calls.length > 0);
          assert.ok(f.calls.every((call) => call.method === 'GET'));
          assert.equal(
            (
              await pool.query(
                'SELECT status,order_date::text AS order_date FROM crm.orders WHERE id=$1',
                [f.orderId],
              )
            ).rows[0].order_date,
            '2026-11-06',
          );
        },
      );
      await t.test(
        'OLIST-T06: preview uses only order resource identities in the current account beyond the old 1,001-row window',
        async () => {
          const f = await fixture();
          const otherAccount = hash('another synthetic Olist account');
          await pool.query(
            'INSERT INTO crm.olist_accounts(account_key) VALUES($1)',
            [otherAccount],
          );
          await pool.query(
            `INSERT INTO crm.olist_resources(id,account_key,kind,identity_hash,reference,state)
             SELECT gen_random_uuid(),$2,kind,identity_hash,reference,'uncertain'
             FROM crm.olist_resources WHERE account_key=$1 AND kind IN ('customer','product')`,
            [config.accountKey, otherAccount],
          );
          await pool.query(
            `INSERT INTO crm.olist_resources(id,account_key,kind,identity_hash,reference)
             SELECT ('00000000-0000-0000-0000-' || lpad(n::text,12,'0'))::uuid,
                    $1,'customer',lpad(to_hex(n),64,'0'),'CRM-Unrelated-' || n
             FROM generate_series(1,1002) AS n`,
            [config.accountKey],
          );
          const oldWindow = await pool.query(
            `SELECT remote_id FROM crm.olist_resources
             WHERE account_key=$1 ORDER BY id LIMIT 1001`,
            [config.accountKey],
          );
          assert.equal(oldWindow.rowCount, 1001);
          assert.ok(oldWindow.rows.every((row) => row.remote_id === null));

          const readResources = async () =>
            (await pool.query('SELECT * FROM crm.olist_resources ORDER BY id'))
              .rows;
          const before = await readResources();
          const beforeCounts = await counts();
          const preview = await f.runtime.preview(f.input);
          assert.equal(preview.eligible, true, JSON.stringify(preview.issues));
          assert.ok(preview.previewToken);
          assert.deepEqual(preview.registrations?.customer, {
            action: 'reuse',
            remoteId: '101',
          });
          const group = preview.registrations?.groups[0];
          assert.equal(group?.action, 'reuse');
          assert.equal(group?.remoteId, '201');
          assert.equal(group?.lines[0].action, 'reuse');
          assert.equal(group?.lines[0].remoteId, '202');
          assert.deepEqual(await readResources(), before);
          assert.deepEqual(await counts(), beforeCounts);

          const check = () =>
            f.runtime.checkPreview({
              ...f.input,
              previewToken: preview.previewToken,
            });
          await pool.query(
            `UPDATE crm.olist_resources SET version=version+1
             WHERE account_key=$1 OR (account_key=$2 AND reference='CRM-Unrelated-1')`,
            [otherAccount, config.accountKey],
          );
          assert.equal((await check()).valid, true);
          await pool.query(
            `UPDATE crm.olist_resources SET version=version+1
             WHERE account_key=$1 AND kind='variation' AND remote_id='202'`,
            [config.accountKey],
          );
          await assert.rejects(check(), { code: 'OLIST_PREVIEW_STALE' });
          assert.deepEqual(
            f.calls
              .map(({ url, method }) => [
                method,
                new URL(url).pathname.replace('/public-api/v3', ''),
              ])
              .filter(([, path]) => /^\/(contatos|produtos)(\/|$)/u.test(path)),
            [
              ['GET', '/contatos/101'],
              ['GET', '/produtos/201'],
              ['GET', '/produtos/202'],
            ],
          );
          assert.ok(f.calls.every(({ method }) => method === 'GET'));
          assert.deepEqual(await counts(), beforeCounts);
        },
      );
      await t.test(
        'WAP-07/08 (F12): another seller never previews, projects or finds the order of a private wallet client',
        async () => {
          const f = await fixture({ status: 'confirmado' });
          await pool.query(
            'UPDATE crm.contacts SET wallet_created=true WHERE id=$1',
            [f.contactId],
          );
          /** @param {string} sellerId */
          const link = (sellerId) =>
            pool.query(
              `INSERT INTO crm.seller_client_links(id,seller_id,contact_id,provenance,status,version,created_by,updated_by,created_at,updated_at)
               VALUES($1,$2,$3,'explicit_link','active',1,$2,$2,$4,$4)`,
              [randomUUID(), sellerId, f.contactId, NOW],
            );
          await link(f.actors.owner.actor.id);
          const before = await counts();
          const number = (
            await pool.query('SELECT number FROM crm.orders WHERE id=$1', [
              f.orderId,
            ])
          ).rows[0].number;
          for (const attempt of [
            () => f.runtime.preview(f.input),
            () => f.runtime.project(f.input),
            () => f.runtime.lookup({ ...f.input, query: number }),
            () => f.runtime.lookup({ ...f.input, query: f.orderId }),
          ])
            await assert.rejects(attempt(), (/** @type {any} */ error) => {
              assert.equal(error.code, 'ORDER_NOT_FOUND');
              assert.doesNotMatch(
                JSON.stringify(error),
                /Comprador|7253|52998224725/u,
              );
              return true;
            });
          assert.equal(f.calls.length, 0, 'no ERP read for a hidden order');
          assert.deepEqual(await counts(), before);
          // Financeiro keeps the company-wide panel read.
          assert.equal(
            (
              await f.runtime.project({
                ...f.actors.finance,
                orderId: f.orderId,
              })
            ).orderId,
            f.orderId,
          );
          // In the seller's wallet the same order previews again.
          await link(f.actors.seller.actor.id);
          const preview = await f.runtime.preview(f.input);
          assert.equal(preview.eligible, true, JSON.stringify(preview.issues));
        },
      );
      await t.test(
        'channel phone and legal name remain sufficient when manual contact name and phone are absent',
        async () => {
          const f = await fixture();
          await pool.query(
            'UPDATE crm.contacts SET display_name=NULL,contact_details_envelope=$2::jsonb WHERE id=$1',
            [
              f.contactId,
              JSON.stringify(
                encryptContactDetails(
                  /** @type {any} */ ({
                    phone: null,
                    email: 'buyer@example.test',
                  }),
                  CONTACT_KEY,
                ),
              ),
            ],
          );
          const identityId = randomUUID(),
            lookupHash = hash('synthetic-phone-' + identityId);
          const iv = randomBytes(12),
            cipher = createCipheriv('aes-256-gcm', CONTACT_KEY, iv);
          cipher.setAAD(
            Buffer.from(
              JSON.stringify(['crm.contact_identities', 1, lookupHash]),
            ),
          );
          const ciphertext = Buffer.concat([
            cipher.update(
              JSON.stringify({ externalIdentityId: '5511999990000' }),
              'utf8',
            ),
            cipher.final(),
          ]);
          const envelope = {
            algorithm: 'AES-256-GCM',
            keyVersion: 1,
            version: 1,
            iv: iv.toString('base64'),
            tag: cipher.getAuthTag().toString('base64'),
            ciphertext: ciphertext.toString('base64'),
          };
          await pool.query(
            "INSERT INTO crm.contact_identities(id,current_contact_id,provider,provider_account_id,channel,external_identity_lookup_hash,identity_kind,phone_status,identity_envelope,created_at,updated_at) VALUES($1,$2,'synthetic','synthetic-account','whatsapp',$3,'phone','confirmed',$4::jsonb,$5,$5)",
            [
              identityId,
              f.contactId,
              lookupHash,
              JSON.stringify(envelope),
              NOW,
            ],
          );
          const preview = await f.runtime.preview(f.input);
          assert.equal(preview.eligible, true, JSON.stringify(preview.issues));
          await pool.query('DELETE FROM crm.contact_identities WHERE id=$1', [
            identityId,
          ]);
          await assert.rejects(
            f.runtime.checkPreview({
              ...f.input,
              previewToken: preview.previewToken,
            }),
            { code: 'OLIST_PREVIEW_STALE' },
          );
        },
      );
      await t.test(
        'one fractional unit blocks the complete export before ERP lookup, without changing commercial validity',
        async () => {
          const f = await fixture({ subtotal: 100 });
          const preview = await f.runtime.preview(f.input);
          assert.equal(preview.eligible, false);
          assert.ok(
            preview.issues.some(
              (/** @type {any} */ issue) =>
                issue.code === 'OLIST_FRACTIONAL_CENT_UNIT',
            ),
          );
          assert.equal(preview.previewToken, null);
          assert.deepEqual(preview.commercial.groups, []);
          assert.equal(f.calls.length, 0);
          assert.equal(
            Number(
              (
                await pool.query(
                  'SELECT final_amount_cents FROM crm.orders WHERE id=$1',
                  [f.orderId],
                )
              ).rows[0].final_amount_cents,
            ),
            100,
          );
        },
      );
      await t.test(
        'a missing remote seller becomes a configuration issue before any creation',
        async () => {
          const f = await fixture({ missingSeller: true });
          const preview = await f.runtime.preview(f.input);
          assert.equal(preview.eligible, false);
          assert.ok(
            preview.issues.some(
              (/** @type {any} */ issue) =>
                issue.code === 'OLIST_SETTINGS_REMOTE_MISSING',
            ),
          );
          assert.equal(preview.previewToken, null);
          assert.ok(f.calls.every((call) => call.method === 'GET'));
        },
      );
      await t.test(
        'confirmed legacy missingFields=[] does not prove source completeness',
        async () => {
          const f = await fixture({ status: 'confirmado', legacy: true });
          const preview = await f.runtime.preview(f.input);
          assert.equal(preview.eligible, false);
          assert.ok(
            preview.issues.some(
              (/** @type {any} */ issue) =>
                issue.code === 'LEGACY_PRICE_BREAKDOWN_REQUIRED',
            ),
          );
          assert.equal(f.calls.length, 0);
        },
      );
      await t.test(
        'paid store order without a supplement stays incomplete and preserves checkout and gateway',
        async () => {
          const f = await fixture();
          const repository = new PostgresOrderRepository({
            database,
            envelopeKey: ORDER_KEY,
          });
          const store = createStoreOrderService({
            repository,
            fabCode: 'SYNTHETIC',
            hmacKey: Buffer.alloc(32, 76),
            acceptTest: true,
            clock: () => STORE_NOW,
          });
          const id = randomUUID();
          const body = storeOrderBody((body) => {
            body.pedido_id = id;
            body.numero_loja = 'LJ-' + id.slice(0, 8).toUpperCase();
            body.pagamento.transaction_nsu = 'preview-store-' + id;
          });
          const result = await store.record({
            actor: 'AUTOMATION_EXECUTOR',
            correlationId: 'synthetic-preview-store',
            record: store.parse(body),
          });
          const persisted = async () =>
            (
              await pool.query(
                'SELECT ficha_envelope,final_amount_cents,paid_on,payment_source,payment_confirmed_at,paid_amount_cents,payment_transaction_nsu,payment_invoice_slug,version FROM crm.orders WHERE id=$1',
                [result.order.id],
              )
            ).rows[0];
          const before = await persisted(),
            countBefore = await counts();
          const preview = await f.runtime.preview({
            ...f.input,
            orderId: result.order.id,
          });
          assert.equal(preview.eligible, false);
          assert.ok(
            preview.issues.some(
              (/** @type {any} */ issue) =>
                issue.code === 'STORE_ORDER_COMPLEMENT_REQUIRED',
            ),
          );
          assert.equal(preview.previewToken, null);
          assert.equal(f.calls.length, 0);
          assert.deepEqual(await persisted(), before);
          assert.deepEqual(await counts(), countBefore);
        },
      );
      await t.test(
        'legacy confirmed preview consumes a real complete supplemental revision and rejects an obsolete source',
        async () => {
          const f = await fixture({ status: 'confirmado' });
          const repository = new PostgresOrderRepository({
            database,
            envelopeKey: ORDER_KEY,
          });
          const legacy = structuredClone(f.ficha);
          delete legacy.sizePricing;
          await pool.query(
            'UPDATE crm.orders SET ficha_envelope=$2::jsonb,version=version+1 WHERE id=$1',
            [
              f.orderId,
              JSON.stringify(
                encryptJson(legacy, `order-ficha:${f.orderId}`, ORDER_KEY),
              ),
            ],
          );
          const historical = (
            await pool.query(
              'SELECT ficha_envelope,final_amount_cents,confirmed_at,confirmed_by,order_date,paid_on FROM crm.orders WHERE id=$1',
              [f.orderId],
            )
          ).rows[0];
          const command = (
            /** @type {number} */ expectedVersion,
            /** @type {any} */ value,
          ) => ({
            actor: f.actors.owner.actor,
            orderId: f.orderId,
            expectedVersion,
            value,
            now: NOW,
            correlationId: 'synthetic-legacy-preview',
          });
          const initialized = await repository.savePriceBreakdown(
            command(2, { action: 'initialize' }),
            undefined,
          );
          const completed = await repository.savePriceBreakdown(
            command(3, {
              action: 'set_subtotals',
              lines: initialized.groups.flatMap((/** @type {any} */ group) =>
                group.lines.map((/** @type {any} */ line) => ({
                  groupId: group.id,
                  lineId: line.id,
                  subtotalCents: 600,
                })),
              ),
            }),
            undefined,
          );
          assert.equal(completed.revision, 2);
          const preview = await f.runtime.preview(f.input);
          assert.equal(preview.eligible, true, JSON.stringify(preview.issues));
          assert.equal(preview.versions.source, 2);
          assert.equal(
            preview.commercial.groups[0].groupId,
            completed.groups[0].id,
          );
          assert.deepEqual(
            (
              await pool.query(
                'SELECT ficha_envelope,final_amount_cents,confirmed_at,confirmed_by,order_date,paid_on FROM crm.orders WHERE id=$1',
                [f.orderId],
              )
            ).rows[0],
            historical,
          );
          legacy.items[0].cor += ' REVISADA';
          await pool.query(
            'UPDATE crm.orders SET ficha_envelope=$2::jsonb,version=version+1 WHERE id=$1',
            [
              f.orderId,
              JSON.stringify(
                encryptJson(legacy, `order-ficha:${f.orderId}`, ORDER_KEY),
              ),
            ],
          );
          const stale = await f.runtime.preview(f.input);
          assert.equal(stale.eligible, false);
          assert.ok(
            stale.issues.some(
              (/** @type {any} */ issue) => issue.code === 'ORDER_SOURCE_STALE',
            ),
          );
          await assert.rejects(
            f.runtime.checkPreview({
              ...f.input,
              previewToken: preview.previewToken,
            }),
            { code: 'OLIST_PREVIEW_STALE' },
          );
        },
      );
      await t.test(
        'store preview consumes its real complete supplement without rewriting checkout and rejects a changed source',
        async () => {
          const f = await fixture();
          const repository = new PostgresOrderRepository({
            database,
            envelopeKey: ORDER_KEY,
          });
          const store = createStoreOrderService({
            repository,
            fabCode: 'SYNTHETIC',
            hmacKey: Buffer.alloc(32, 77),
            acceptTest: true,
            clock: () => STORE_NOW,
          });
          const id = randomUUID();
          const body = storeOrderBody((body) => {
            body.pedido_id = id;
            body.numero_loja = 'LJ-' + id.slice(0, 8).toUpperCase();
            body.pagamento.transaction_nsu = 'preview-complete-store-' + id;
          });
          const saved = await store.record({
            actor: 'AUTOMATION_EXECUTOR',
            correlationId: 'synthetic-store-preview',
            record: store.parse(body),
          });
          const frozen = async () =>
            (
              await pool.query(
                "SELECT to_jsonb(orders)-'version'-'commercial_revision'-'updated_at' AS frozen FROM crm.orders WHERE id=$1",
                [saved.order.id],
              )
            ).rows[0].frozen;
          const before = await frozen();
          const command = (
            /** @type {number} */ expectedVersion,
            /** @type {any} */ value,
          ) => ({
            actor: f.actors.admin.actor,
            orderId: saved.order.id,
            expectedVersion,
            value,
            now: NOW,
            correlationId: 'synthetic-store-preview',
          });
          const initialized = await repository.savePriceBreakdown(
            command(1, { action: 'initialize' }),
            undefined,
          );
          const completed = await repository.savePriceBreakdown(
            command(2, {
              action: 'set_store_details',
              deliveryOn: '2026-11-20',
              applications: initialized.groups.map(
                (/** @type {any} */ group) => ({
                  groupId: group.id,
                  application: 'SUBLIMAÇÃO',
                }),
              ),
              registration,
            }),
            undefined,
          );
          assert.deepEqual(completed.issues, []);
          const order = /** @type {any} */ (
            await repository.findById(saved.order.id)
          );
          const sources = await repository.readPriceBreakdowns([order]);
          const source = orderSourceView(order, sources.get(order.id));
          const plan = buildOlistPreviewPlan({
            source,
            buyer: /** @type {any} */ (source.order).buyer,
            settings,
            now: NOW,
          });
          assert.equal(plan.eligible, true, JSON.stringify(plan.issues));
          const group = plan.commercial.groups[0],
            line = group.lines[0];
          const identity = [
            'garment',
            'color',
            'fabric',
            'application',
            'collar',
            'audience',
          ].map((key) =>
            group.attributes[key].normalize('NFC').toLocaleLowerCase('pt-BR'),
          );
          const sku =
            'CRM-P-' +
            identityHash(config.hmacKey, 'product', [
              config.accountKey,
              identity,
            ]);
          f.responses.set('/produtos', {
            itens: [{ id: 401, sku }],
            paginacao: { offset: 0, total: 1, limit: 50 },
          });
          f.responses.set('/produtos/401', {
            id: 401,
            tipo: 'V',
            ncm: settings.productFiscal.ncm,
            origem: settings.productFiscal.origin,
            unidade: settings.productFiscal.unit,
            situacao: 'A',
            sku,
            descricao: [
              'garment',
              'color',
              'fabric',
              'application',
              'collar',
              'audience',
            ]
              .map((key) => group.attributes[key])
              .filter((value) => value !== '')
              .join(' | '),
            variacoes: [
              {
                id: 402,
                sku: 'STORE-SYNTHETIC',
                grade: [{ chave: 'Tamanho', valor: line.size }],
              },
            ],
          });
          f.responses.set('/produtos/402', {
            id: 402,
            sku: 'STORE-SYNTHETIC',
            tipoVariacao: 'V',
            situacao: 'A',
            produtoPai: { id: 401 },
          });
          const input = { ...f.input, orderId: order.id };
          const preview = await f.runtime.preview(input);
          assert.equal(preview.eligible, true, JSON.stringify(preview.issues));
          assert.equal(preview.versions.source, 2);
          assert.equal(
            preview.commercial.totalCents,
            saved.order.finalAmountCents,
          );
          assert.equal(
            preview.registrations?.groups[0].lines[0].action,
            'reuse',
          );
          assert.deepEqual(await frozen(), before);
          const changed = structuredClone(saved.order.ficha);
          changed.items[0].cor += ' REVISADA';
          await pool.query(
            'UPDATE crm.orders SET ficha_envelope=$2::jsonb,version=version+1 WHERE id=$1',
            [
              order.id,
              JSON.stringify(
                encryptJson(changed, `order-ficha:${order.id}`, ORDER_KEY),
              ),
            ],
          );
          const stale = await f.runtime.preview(input);
          assert.equal(stale.eligible, false);
          assert.ok(
            stale.issues.some(
              (/** @type {any} */ issue) => issue.code === 'ORDER_SOURCE_STALE',
            ),
          );
          await assert.rejects(
            f.runtime.checkPreview({
              ...input,
              previewToken: preview.previewToken,
            }),
            { code: 'OLIST_PREVIEW_STALE' },
          );
          assert.ok(f.calls.every((call) => call.method === 'GET'));
        },
      );
      await t.test(
        'receipt expires at exactly fifteen minutes, rejects tampering and cannot cross order/session boundaries',
        async () => {
          const f = await fixture();
          const preview = await f.runtime.preview(f.input);
          f.setClock(new Date(NOW.getTime() + 899999));
          assert.equal(
            (
              await f.runtime.checkPreview({
                ...f.input,
                previewToken: preview.previewToken,
              })
            ).valid,
            true,
          );
          f.setClock(new Date(NOW.getTime() + 900000));
          await assert.rejects(
            f.runtime.checkPreview({
              ...f.input,
              previewToken: preview.previewToken,
            }),
            { code: 'OLIST_PREVIEW_EXPIRED' },
          );
          f.setClock(NOW);
          assert.ok(preview.previewToken);
          const envelope = JSON.parse(
            Buffer.from(preview.previewToken, 'base64url').toString('utf8'),
          );
          envelope.tag = Buffer.alloc(16).toString('base64url');
          await assert.rejects(
            f.runtime.checkPreview({
              ...f.input,
              previewToken: Buffer.from(JSON.stringify(envelope)).toString(
                'base64url',
              ),
            }),
            { code: 'OLIST_PREVIEW_INVALID' },
          );
          await pool.query(
            'UPDATE crm.users SET olist_enabled=true,olist_authorization_version=1 WHERE id=$1',
            [f.actors.owner.actor.id],
          );
          await assert.rejects(
            f.runtime.checkPreview({
              ...f.actors.owner,
              orderId: f.orderId,
              previewToken: preview.previewToken,
            }),
            { code: 'OLIST_PREVIEW_INVALID' },
          );
          await assert.rejects(
            f.runtime.checkPreview({
              ...f.input,
              orderId: randomUUID(),
              previewToken: preview.previewToken,
            }),
            { code: 'ORDER_NOT_FOUND' },
          );
        },
      );
      await t.test(
        'order, customer, settings, connection and resource revisions invalidate a previously complete receipt',
        async () => {
          for (const [sql, target] of [
            [
              'UPDATE crm.orders SET version=version+1,commercial_revision=commercial_revision+1 WHERE id=$1',
              'orderId',
            ],
            [
              'UPDATE crm.contacts SET version=version+1 WHERE id=$1',
              'contactId',
            ],
            [
              'UPDATE crm.olist_settings SET version=version+1 WHERE account_key=$1',
              'account',
            ],
            [
              'UPDATE crm.olist_connections SET generation=generation+1,version=version+1 WHERE context_key=$1',
              'context',
            ],
            [
              'UPDATE crm.olist_resources SET version=version+1 WHERE account_key=$1',
              'account',
            ],
          ]) {
            const f = await fixture();
            const preview = await f.runtime.preview(f.input);
            assert.equal(preview.eligible, true);
            await pool.query(sql, [
              target === 'orderId'
                ? f.orderId
                : target === 'contactId'
                  ? f.contactId
                  : target === 'account'
                    ? config.accountKey
                    : config.contextKey,
            ]);
            await assert.rejects(
              f.runtime.checkPreview({
                ...f.input,
                previewToken: preview.previewToken,
              }),
              { code: 'OLIST_PREVIEW_STALE' },
            );
          }
          // Compatible payment/delivery/first-print updates bump version without
          // bumping commercial_revision and must not invalidate a confirmed preview.
          const compat = await fixture();
          const compatPreview = await compat.runtime.preview(compat.input);
          assert.equal(compatPreview.eligible, true);
          await pool.query(
            "UPDATE crm.orders SET version=version+1,paid_on='2026-11-06'::date,delivered_on='2026-11-20'::date,finance_payment_review_required=false WHERE id=$1",
            [compat.orderId],
          );
          assert.equal(
            (
              await compat.runtime.checkPreview({
                ...compat.input,
                previewToken: compatPreview.previewToken,
              })
            ).valid,
            true,
          );
        },
      );
      await t.test(
        'current checkbox, disabled user and revoked session override supplied actors and valid receipts',
        async () => {
          for (const mutation of ['checkbox', 'disabled', 'session']) {
            const f = await fixture();
            const preview = await f.runtime.preview(f.input);
            if (mutation === 'checkbox')
              await pool.query(
                'UPDATE crm.users SET olist_enabled=false,olist_authorization_version=olist_authorization_version+1 WHERE id=$1',
                [f.actors.seller.actor.id],
              );
            if (mutation === 'disabled')
              await pool.query(
                'UPDATE crm.users SET disabled_at=$2 WHERE id=$1',
                [f.actors.seller.actor.id, NOW],
              );
            if (mutation === 'session')
              await pool.query(
                'UPDATE crm.sessions SET revoked_at=$2 WHERE token_hash=$1',
                [f.input.sessionBinding, NOW],
              );
            await assert.rejects(
              f.runtime.checkPreview({
                ...f.input,
                previewToken: preview.previewToken,
              }),
              { code: 'FORBIDDEN' },
            );
            await assert.rejects(f.runtime.preview(f.input), {
              code: 'FORBIDDEN',
            });
          }
          const f = await fixture();
          await assert.rejects(
            f.runtime.preview({ ...f.actors.admin, orderId: f.orderId }),
            { code: 'FORBIDDEN' },
          );
        },
      );
      await t.test(
        'OLC-02: an enabled pilot Financeiro has no commercial read of the Order and cannot preview, check or export it',
        async () => {
          const f = await fixture({ pilotRoles: ['seller', 'finance'] });
          await pool.query(
            'UPDATE crm.olist_accounts SET creation_enabled=true,recovery_required=false WHERE account_key=$1',
            [config.accountKey],
          );
          const finance = { ...f.actors.finance, orderId: f.orderId };
          await assert.rejects(f.runtime.preview(finance), {
            code: 'FORBIDDEN',
            statusCode: 403,
          });
          assert.equal(f.calls.length, 0);
          const valid = await f.runtime.preview(f.input);
          assert.equal(valid.eligible, true, JSON.stringify(valid.issues));
          // Even a receipt sealed for that same actor, session and order.
          const previewToken = reseal(
            f.input,
            valid.previewToken,
            () => undefined,
            finance,
          );
          const before = await counts();
          await assert.rejects(
            f.runtime.checkPreview({ ...finance, previewToken }),
            { code: 'FORBIDDEN', statusCode: 403 },
          );
          await assert.rejects(
            f.runtime.exportOrder({
              ...finance,
              previewToken,
              idempotencyKey: 'finance-without-commercial-read',
            }),
            { code: 'FORBIDDEN', statusCode: 403 },
          );
          assert.deepEqual(await counts(), before);
          // Control: every other gate was open for the enabled seller.
          const accepted = await f.runtime.exportOrder({
            ...f.input,
            previewToken: valid.previewToken,
            idempotencyKey: 'seller-with-commercial-read',
          });
          assert.equal(accepted.state, 'queued');
        },
      );
      await t.test(
        'commercial fallback projection preserves ownership without granting Olist preview',
        async () => {
          const f = await fixture();
          assert.equal(
            (
              await f.runtime.project({
                ...f.actors.owner,
                action: 'order.read',
                orderId: f.orderId,
              })
            ).orderId,
            f.orderId,
          );
          assert.equal(
            (
              await f.runtime.project({
                ...f.actors.admin,
                action: 'order.read',
                orderId: f.orderId,
              })
            ).orderId,
            f.orderId,
          );
          await assert.rejects(
            f.runtime.preview({ ...f.actors.admin, orderId: f.orderId }),
            { code: 'FORBIDDEN' },
          );
          await pool.query(
            'UPDATE crm.orders SET manual_owner_id=$2 WHERE id=$1',
            [f.orderId, f.actors.admin.actor.id],
          );
          await assert.rejects(
            f.runtime.project({
              ...f.actors.owner,
              action: 'order.read',
              orderId: f.orderId,
            }),
            { code: 'FORBIDDEN' },
          );
        },
      );
      await t.test(
        'a settings change during HTTP discovery is fenced before a receipt can be returned',
        async () => {
          const f = await fixture({
            changeDuringFetch: () =>
              pool
                .query(
                  'UPDATE crm.olist_settings SET version=version+1 WHERE account_key=$1',
                  [config.accountKey],
                )
                .then(() => {}),
          });
          const before = await counts();
          await assert.rejects(f.runtime.preview(f.input), {
            code: 'OLIST_PREVIEW_STALE',
          });
          assert.deepEqual(await counts(), before);
        },
      );
      await t.test(
        'mounted preview routes require session, CSRF, enabled checkbox and strict bodies',
        async () => {
          const f = await fixture();
          const api = createApi(
            {},
            {
              olist: f.runtime,
              logger: /** @type {any} */ ({ info() {}, warn() {}, error() {} }),
            },
          );
          const headers = {
            cookie: `crm_session=${f.actors.seller.token}; crm_csrf=synthetic-csrf`,
            origin: environment.APP_ORIGIN,
            'x-csrf-token': 'synthetic-csrf',
          };
          const url = '/api/v1/orders/' + f.orderId + '/olist/preview';
          try {
            const response = await api.inject({
              method: 'POST',
              url,
              headers,
              payload: {},
            });
            assert.equal(response.statusCode, 200, response.body);
            assert.equal(response.json().eligible, true);
            assert.equal(
              response.headers['cache-control'],
              'private, no-store',
            );
            const check = await api.inject({
              method: 'POST',
              url: url + '/check',
              headers,
              payload: { previewToken: response.json().previewToken },
            });
            assert.equal(check.statusCode, 200, check.body);
            for (const [
              badHeaders,
              payload,
              expected,
            ] of /** @type {Array<[Record<string,string>,Record<string,unknown>,number]>} */ ([
              [{ ...headers, 'x-csrf-token': 'wrong' }, {}, 403],
              [{ ...headers, cookie: '' }, {}, 403],
              [headers, { totalCents: 1 }, 400],
              [
                { ...headers, cookie: `crm_session=${f.actors.admin.token}` },
                {},
                403,
              ],
            ])) {
              const rejected = await api.inject({
                method: 'POST',
                url,
                headers: badHeaders,
                payload,
              });
              assert.equal(rejected.statusCode, expected, rejected.body);
            }
          } finally {
            await api.close();
          }
        },
      );
      /** L1 helper: one export generation row for the fixture order, with a
       * controllable state/age (a direct INSERT: archived rows are history).
       * @param {{orderId:string,input:any}} f @param {string} state @param {Date} createdAt @param {string|null} code @param {boolean} [withJob] */
      async function seedGeneration(
        f,
        state,
        createdAt,
        code,
        withJob = false,
      ) {
        const id = randomUUID();
        await pool.query(
          "INSERT INTO crm.olist_exports(id,account_key,context_key,connection_generation,order_id,order_version,settings_version,actor_id,authorization_version,reference,state,stage,snapshot_envelope,last_error_code,created_at) VALUES($1,$2,$3,1,$4,1,1,$5,1,$6,$7,'customer',$8::jsonb,$9,$10)",
          [
            id,
            config.accountKey,
            config.contextKey,
            f.orderId,
            f.input.actor.id,
            'CRM-' + id,
            state,
            JSON.stringify(
              seal(
                {},
                config.envelopeKey,
                'export-snapshot',
                config.accountKey,
                id,
              ),
            ),
            code,
            createdAt,
          ],
        );
        if (withJob)
          await pool.query(
            "INSERT INTO crm.outbox_jobs(id,job_type,idempotency_key,olist_export_id,status,queue,effect_policy,available_at,created_at,updated_at) VALUES($1,'olist.export',$2,$3,'pending','olist','queryable',$4,$4,$4)",
            [randomUUID(), id, id, createdAt],
          );
        return id;
      }
      await t.test(
        'L1: an invalidated generation is archived history; only the ACTIVE one blocks a new preview and fills the projection',
        async () => {
          const f = await fixture();
          const projectInput = {
            ...f.input,
            action: 'olist.read',
          };
          // Only an archived generation: the order reads as "no operation" for
          // a new preview, while the projection explains the archived one.
          await seedGeneration(
            f,
            'invalidated',
            new Date(NOW.getTime() - 60000),
            'OLIST_EXPORT_INVALIDATED',
          );
          const clean = await f.runtime.preview(f.input);
          assert.equal(clean.eligible, true, JSON.stringify(clean.issues));
          assert.ok(
            !clean.issues.some(
              (/** @type {any} */ issue) =>
                issue.code === 'OLIST_OPERATION_EXISTS',
            ),
          );
          assert.deepEqual((await f.runtime.project(projectInput)).operation, {
            state: 'invalidated',
            stage: 'customer',
            number: null,
            errorCode: 'OLIST_EXPORT_INVALIDATED',
          });
          // A newer ACTIVE generation (created before a later archived one, to
          // prove ordering by state first): blocks the preview, wins the
          // projection, and never raises on the extra history row.
          await seedGeneration(
            f,
            'queued',
            new Date(NOW.getTime() - 30000),
            null,
          );
          await seedGeneration(
            f,
            'invalidated',
            new Date(NOW.getTime() + 60000),
            'OLIST_EXPORT_INVALIDATED',
          );
          const blocked = await f.runtime.preview(f.input);
          assert.equal(blocked.eligible, false);
          assert.ok(
            blocked.issues.some(
              (/** @type {any} */ issue) =>
                issue.code === 'OLIST_OPERATION_EXISTS',
            ),
          );
          const projection = await f.runtime.project(projectInput);
          assert.equal(projection.operation?.state, 'queued');
          assert.equal('errorCode' in (projection.operation ?? {}), false);
        },
      );
      await t.test(
        'L1: the API command invalidates a pre-sale generation locally (no ERP call, works with a broken connection), keeps the reason sealed and frees the order for a new preview',
        async () => {
          const REASON = 'MOTIVO_PRIVADO_SINTETICO_DE_INVALIDACAO';
          const f = await fixture();
          const id = await seedGeneration(f, 'queued', NOW, null, true);
          /** @param {any} [patch] */
          const command = (patch = {}) => ({
            ...f.actors.admin,
            orderId: f.orderId,
            idempotencyKey: 'invalidate-key-1',
            operationId: id,
            expectedVersion: 1,
            reason: REASON,
            ...patch,
          });
          // The ERP connection needs reconnection: the command is still local.
          await pool.query(
            'UPDATE crm.olist_connections SET reconnect_required=true WHERE account_key=$1',
            [config.accountKey],
          );
          // Not the administrator: refused before any effect, for everybody else.
          for (const who of ['owner', 'seller', 'finance']) {
            await assert.rejects(
              f.runtime.invalidate(command({ ...f.actors[who] })),
              { code: 'FORBIDDEN', statusCode: 403 },
              who,
            );
          }
          // Stale version: nothing changes.
          await assert.rejects(
            f.runtime.invalidate(command({ expectedVersion: 9 })),
            { code: 'VERSION_CONFLICT' },
          );
          const receipt = await f.runtime.invalidate(command());
          assert.deepEqual(receipt, {
            operationId: id,
            orderId: f.orderId,
            state: 'invalidated',
            version: 2,
          });
          assert.deepEqual(f.calls, [], 'zero ERP HTTP');
          const row = (
            await pool.query(
              'SELECT state,version,last_error_code FROM crm.olist_exports WHERE id=$1',
              [id],
            )
          ).rows[0];
          assert.deepEqual(row, {
            state: 'invalidated',
            version: 2,
            last_error_code: 'OLIST_EXPORT_INVALIDATED',
          });
          assert.equal(
            (
              await pool.query(
                'SELECT status FROM crm.outbox_jobs WHERE olist_export_id=$1',
                [id],
              )
            ).rows[0].status,
            'completed',
          );
          const audit = await pool.query(
            "SELECT actor_id,reason FROM crm.audit_events WHERE action='olist.invalidate' AND target_id=$1",
            [id],
          );
          assert.deepEqual(audit.rows, [
            {
              actor_id: f.actors.admin.actor.id,
              reason: 'OLIST_EXPORT_INVALIDATED',
            },
          ]);
          // The reason exists only inside the sealed envelope: no readable
          // copy in the audit, events, jobs, idempotency records or receipts.
          for (const table of [
            'audit_events',
            'olist_events',
            'outbox_jobs',
            'idempotency_records',
            'olist_export_invalidations',
          ]) {
            assert.equal(
              Number(
                (
                  await pool.query(
                    'SELECT count(*) AS n FROM crm.' +
                      table +
                      ' t WHERE t::text LIKE $1',
                    ['%MOTIVO_PRIVADO%'],
                  )
                ).rows[0].n,
              ),
              0,
              table,
            );
          }
          const eventCount = async () =>
            Number(
              (
                await pool.query(
                  "SELECT count(*) AS n FROM crm.olist_events WHERE export_id=$1 AND event_code='OLIST_EXPORT_INVALIDATED'",
                  [id],
                )
              ).rows[0].n,
            );
          assert.equal(await eventCount(), 1);
          // Same key and body: the stored receipt, no second effect. Another
          // key on the already invalidated generation: marked as a replay.
          assert.deepEqual(await f.runtime.invalidate(command()), receipt);
          assert.deepEqual(
            await f.runtime.invalidate(
              command({ idempotencyKey: 'invalidate-key-2' }),
            ),
            { ...receipt, replayed: true },
          );
          assert.equal(await eventCount(), 1);
          // Access is revalidated under lock, replay included.
          await pool.query(
            'DELETE FROM crm.user_capabilities WHERE user_id=$1',
            [f.actors.admin.actor.id],
          );
          await assert.rejects(f.runtime.invalidate(command()), {
            code: 'FORBIDDEN',
          });
          await pool.query(
            "INSERT INTO crm.user_capabilities(user_id,capability) VALUES($1,'COMMERCIAL_ADMIN')",
            [f.actors.admin.actor.id],
          );
          // The archived generation no longer blocks the order.
          await pool.query(
            'UPDATE crm.olist_connections SET reconnect_required=false WHERE account_key=$1',
            [config.accountKey],
          );
          const next = await f.runtime.preview(f.input);
          assert.equal(next.eligible, true, JSON.stringify(next.issues));
          assert.equal(
            (await f.runtime.project({ ...f.input, action: 'olist.read' }))
              .operation?.errorCode,
            'OLIST_EXPORT_INVALIDATED',
          );
        },
      );
      await t.test(
        'OLC-T02: confirmed order with frozen freightCents previews, validates and freezes freight outside unit prices; mismatched total fails',
        async () => {
          const f = await fixture({
            status: 'pendente',
            pilotRoles: ['seller'],
          });
          await pool.query(
            'UPDATE crm.olist_accounts SET creation_enabled=true,recovery_required=false WHERE account_key=$1',
            [config.accountKey],
          );
          await withTransaction(pool, async (tx) => {
            await tx.query(
              "SELECT set_config('crm.order_pricing_rule','pieces-freight-v1',true)",
            );
            await tx.query(
              "UPDATE crm.orders SET freight_cents=1590,freight_source='seller',freight_set_by=$2,freight_set_at=$3,pricing_rule='pieces-freight-v1',version=version+1 WHERE id=$1",
              [f.orderId, f.actors.owner.actor.id, NOW],
            );
            await tx.query(
              "UPDATE crm.orders SET status='confirmado',final_amount_cents=600+1590,order_date='2026-11-06'::date,confirmed_at=$3,confirmed_by=$2,version=version+1 WHERE id=$1",
              [f.orderId, f.actors.owner.actor.id, NOW],
            );
          });
          const preview = await f.runtime.preview(f.input);
          assert.equal(preview.eligible, true, JSON.stringify(preview.issues));
          assert.equal(preview.commercial.freightCents, 1590);
          assert.equal(preview.commercial.totalCents, 2190);
          assert.equal(
            preview.commercial.groups[0].lines[0].unitLexeme,
            '2.00',
          );
          assert.equal(
            (
              await f.runtime.checkPreview({
                ...f.input,
                previewToken: preview.previewToken,
              })
            ).valid,
            true,
          );
          const accepted = await f.runtime.exportOrder({
            ...f.input,
            previewToken: preview.previewToken,
            idempotencyKey: 'freight-positive-export',
          });
          const row = (
            await pool.query(
              'SELECT snapshot_envelope FROM crm.olist_exports WHERE id=$1',
              [accepted.operationId],
            )
          ).rows[0];
          const frozen = open(
            row.snapshot_envelope,
            config.envelopeKey,
            'export-snapshot',
            config.accountKey,
            accepted.operationId,
          );
          assert.equal(frozen.commercial.freightCents, 1590);
          assert.equal(frozen.commercial.totalCents, 2190);

          const bad = await fixture({ status: 'pendente' });
          await withTransaction(pool, async (tx) => {
            await tx.query(
              "SELECT set_config('crm.order_pricing_rule','pieces-freight-v1',true)",
            );
            await tx.query(
              "UPDATE crm.orders SET freight_cents=500,freight_source='seller',freight_set_by=$2,freight_set_at=$3,pricing_rule='pieces-freight-v1',version=version+1 WHERE id=$1",
              [bad.orderId, bad.actors.owner.actor.id, NOW],
            );
            await tx.query(
              "UPDATE crm.orders SET status='confirmado',final_amount_cents=600,order_date='2026-11-06'::date,confirmed_at=$3,confirmed_by=$2,version=version+1 WHERE id=$1",
              [bad.orderId, bad.actors.owner.actor.id, NOW],
            );
          });
          const rejected = await bad.runtime.preview(bad.input);
          assert.equal(rejected.eligible, false);
          assert.ok(
            rejected.issues.some(
              (/** @type {any} */ issue) =>
                issue.code === 'OLIST_TOTAL_MISMATCH' &&
                issue.field === 'finalAmountCents',
            ),
          );
        },
      );
    } finally {
      await pool.query('DROP SCHEMA IF EXISTS crm_meta CASCADE');
      await pool.query('DROP SCHEMA IF EXISTS crm CASCADE');
      await pool.end();
    }
  });
