import { expect, test } from '@playwright/test';

/**
 * MED-06/08: a message from the customer moves the conversation version while
 * the seller records or reviews a file. This double keeps the API rules the
 * composer relies on: an upload or send under an old version answers 409, a
 * repeated key replays its receipt before the version check, and one media
 * belongs to one message.
 */

const png = 'test/fixtures/media-composer.png';

/** @returns {{wait:Promise<void>,open:()=>void}} */
function gate() {
  let open = () => {};
  const wait = /** @type {Promise<void>} */ (
    new Promise((resolve) => {
      open = () => resolve(undefined);
    })
  );
  return { wait, open };
}

/** @param {import('@playwright/test').Page} page */
async function setup(page) {
  const conversations = [1, 2].map((number) => ({
    id: `conversation-${number}`,
    version: 4,
    channel: 'whatsapp',
    state: 'em_atendimento',
    automationState: 'human',
    automationEpoch: 2,
    assignedUser: { id: 'seller-1', functionName: 'Vendedor' },
    handoff: null,
    contact: {
      id: `contact-${number}`,
      label: `Cliente sintético ${number}`,
      externalId: '5500000000000',
    },
    lastMessage: {
      id: `initial-${number}`,
      type: 'text',
      preview: 'Mensagem inicial',
      direction: 'inbound',
    },
  }));
  const current = conversations[0];
  const thread = /** @type {any[]} */ ([current.lastMessage]);
  const uploads = /** @type {{key:string,version:number}[]} */ ([]);
  const sends = /** @type {{key:string,body:any}[]} */ ([]);
  const receipts = new Set();
  const attached = new Set();
  let events = 0;
  /** @type {import('@playwright/test').Route|null} */ let stream = null;
  /** Switches a test turns on and off while the page runs. */
  const network = {
    /** @type {Promise<void>|null} */ upload: null,
    /** @type {Promise<void>|null} */ response: null,
    /** @type {''|'request'|'response'} */ lose: '',
    genericUploadConflict: false,
  };

  await page
    .context()
    .addCookies([
      { name: 'crm_csrf', value: 'csrf-media', url: 'http://127.0.0.1:4173' },
    ]);
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const key = request.headers()['idempotency-key'];
    if (path === '/api/v1/sessions/current')
      return route.fulfill({
        json: {
          user: { id: 'seller-1', functionName: 'Vendedor', capabilities: [] },
        },
      });
    if (path === '/api/v1/events') {
      stream = route;
      return;
    }
    if (path === '/api/v1/inbox/conversations') {
      const bucket = url.searchParams.get('bucket');
      return route.fulfill({
        json: {
          items: conversations.map((item) =>
            bucket ? { ...item, bucket } : item,
          ),
          totalCount: 2,
          nextCursor: null,
        },
      });
    }
    if (/\/subjects$/u.test(path))
      return route.fulfill({
        json: {
          currentSubjectId: null,
          needsSubjectMessageIds: [],
          links: [],
          orders: [],
          ordersHasMore: false,
          subjects: [],
        },
      });
    const detail = /^\/api\/v1\/inbox\/conversations\/([^/]+)$/u.exec(path);
    if (detail)
      return route.fulfill({
        json: {
          conversation: conversations.find((item) => item.id === detail[1]),
          messages:
            detail[1] === current.id ? thread : [conversations[1].lastMessage],
          suggestion: null,
        },
      });
    if (path.endsWith('/media') && request.method() === 'POST') {
      const version = Number(
        /name="expectedVersion"\r\n\r\n(\d+)/u.exec(
          request.postDataBuffer()?.toString('latin1') ?? '',
        )?.[1],
      );
      uploads.push({ key, version });
      const mediaId = `media-${uploads.length}`;
      if (network.upload) await network.upload;
      // The API checks the version again once the whole file has arrived.
      return version === current.version
        ? route.fulfill({ status: 202, json: { mediaId, state: 'processing' } })
        : route.fulfill({
            status: 409,
            json: network.genericUploadConflict
              ? {}
              : { accepted: false, error: { code: 'MEDIA_CONFLICT' } },
          });
    }
    if (/\/media\/[^/]+$/u.test(path))
      return route.fulfill({
        json: { mediaId: path.split('/').at(-1), state: 'ready' },
      });
    if (path.endsWith('/messages') && request.method() === 'POST') {
      const body = request.postDataJSON();
      sends.push({ key, body });
      if (network.lose === 'request') return route.abort('failed');
      if (!receipts.has(key)) {
        if (
          body.expectedVersion !== current.version ||
          attached.has(body.content.mediaId)
        )
          return route.fulfill({
            status: 409,
            json: { accepted: false, error: { code: 'INBOX_CONFLICT' } },
          });
        receipts.add(key);
        attached.add(body.content.mediaId);
        current.version += 1;
        thread.push({
          id: `sent-${thread.length}`,
          type: body.messageType,
          preview: body.content.caption || 'Anexo enviado pelo CRM',
          direction: 'outbound',
          authorKind: 'human',
          authorId: 'seller-1',
          deliveryStatus: 'sent',
          occurredAt: '2026-12-15T10:00:00Z',
          media: {
            mediaId: body.content.mediaId,
            kind: body.messageType,
            state: 'lost',
            contentUrl: null,
          },
        });
      }
      if (network.response) await network.response;
      return network.lose === 'response'
        ? route.abort('failed')
        : route.fulfill({ status: 202, json: { id: `sent-${key}` } });
    }
    return route.fulfill({ json: { items: [], users: [], order: null } });
  });
  await page.goto('/inbox');
  await expect(
    page.getByRole('textbox', { name: 'Responder', exact: true }),
  ).toBeVisible();

  /** Tells the page something changed, as the live stream does. */
  async function announce() {
    await expect.poll(() => Boolean(stream)).toBe(true);
    const open = stream;
    stream = null;
    events += 1;
    await open?.fulfill({
      contentType: 'text/event-stream',
      body: `retry: 100\n\nevent: inbox.conversation.changed\nid: synthetic-${events}\ndata: {"type":"inbox.conversation.changed","conversationId":"conversation-1"}\n\n`,
    });
  }
  /** The customer writes; the page may not know yet. @param {string} text */
  function customerWrites(text) {
    current.version += 1;
    thread.push({
      id: `received-${thread.length}`,
      type: 'text',
      preview: text,
      direction: 'inbound',
      occurredAt: '2026-12-15T10:00:00Z',
    });
  }
  return {
    announce,
    current,
    customerWrites,
    network,
    sends,
    uploads,
    /** @param {string} text */
    async receive(text) {
      customerWrites(text);
      await announce();
      await expect(page.locator('.thread').getByText(text)).toBeVisible();
    },
    outbound: () => thread.filter((item) => item.direction === 'outbound'),
  };
}

/** @param {import('@playwright/test').Page} page */
async function fakeMicrophone(page) {
  await page.addInitScript(() => {
    const evidence = { stops: 0 };
    /** @type {any} */ (globalThis).__mic = evidence;
    globalThis.navigator.mediaDevices.getUserMedia = async () =>
      /** @type {any} */ ({
        getTracks: () => [{ stop: () => evidence.stops++ }],
      });
    class Recorder extends globalThis.EventTarget {
      static isTypeSupported() {
        return true;
      }
      mimeType = 'audio/ogg;codecs=opus';
      state = 'inactive';
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        globalThis.queueMicrotask(() => {
          this.dispatchEvent(
            new globalThis.MessageEvent('dataavailable', {
              data: new globalThis.Blob([new Uint8Array(128)], {
                type: this.mimeType,
              }),
            }),
          );
          this.dispatchEvent(new globalThis.Event('stop'));
        });
      }
    }
    /** @type {any} */ (globalThis).MediaRecorder = Recorder;
  });
}

/** @param {import('@playwright/test').Page} page */
const microphoneStops = (page) =>
  page.evaluate(() => /** @type {any} */ (globalThis).__mic.stops);

/** @param {import('@playwright/test').Page} page */
function controls(page) {
  /** @param {string} name */
  const button = (name) => page.getByRole('button', { name, exact: true });
  return {
    alert: page.locator('.media-composer').getByRole('alert'),
    audio: page.getByLabel('Prévia do áudio'),
    caption: page.getByRole('textbox', { name: 'Legenda' }),
    more: button('Mais opções de mensagem'),
    preview: page.getByAltText('Prévia do anexo'),
    record: button('Gravar áudio'),
    retry: button('Tentar enviar novamente'),
    send: button('Enviar anexo'),
    stop: button('Parar gravação'),
  };
}

/** @param {import('@playwright/test').Page} page @param {string} text */
async function attach(page, text) {
  const { caption, send } = controls(page);
  await page.getByLabel('Arquivo para anexar').setInputFiles(png);
  await caption.fill(text);
  await expect(send).toBeEnabled();
}

test('MED-08 a customer message keeps the recording running and it is sent once', async ({
  page,
}) => {
  await fakeMicrophone(page);
  const state = await setup(page);
  const { audio, record, send, stop } = controls(page);
  await record.click();
  await expect(stop).toBeFocused();
  await state.receive('Mudei a cor para azul');
  await expect(stop).toBeFocused();
  expect(await microphoneStops(page)).toBe(0);
  await page.keyboard.press('Enter');
  await expect(audio).toBeVisible();
  await expect(send).toBeEnabled();
  expect(state.uploads.map((item) => item.version)).toEqual([5]);
  await send.click();
  await expect(audio).toHaveCount(0);
  expect(state.sends).toHaveLength(1);
  expect(state.sends[0].body).toEqual({
    expectedVersion: 5,
    messageType: 'audio',
    content: { mediaId: 'media-1' },
    reason: 'Envio humano de anexo',
  });
  expect(state.outbound()).toHaveLength(1);
});

test('MED-08 a customer message keeps the audio ready to review, with its focus', async ({
  page,
}) => {
  await fakeMicrophone(page);
  const state = await setup(page);
  const { audio, record, send, stop } = controls(page);
  await record.click();
  await stop.click();
  await expect(send).toBeEnabled();
  const source = await audio.getAttribute('src');
  await audio.focus();
  await state.receive('Você recebeu minha arte?');
  await state.receive('É para sexta');
  await expect(audio).toHaveAttribute('src', source ?? 'missing');
  await expect(audio).toBeFocused();
  await expect(
    page.getByText('Ouça a gravação e envie quando quiser.'),
  ).toBeVisible();
  // The validated file is not tied to the version: no second upload.
  await send.click();
  await expect(audio).toHaveCount(0);
  expect(state.uploads).toHaveLength(1);
  expect(state.sends).toHaveLength(1);
  expect(state.sends[0].body).toMatchObject({
    expectedVersion: 6,
    content: { mediaId: 'media-1' },
  });
  expect(state.outbound()).toHaveLength(1);
});

test('MED-08 a customer message keeps file, caption and focus; one send uses the current version', async ({
  page,
}) => {
  const state = await setup(page);
  const { caption, more, preview, send } = controls(page);
  await attach(page, 'Arte da frente');
  await caption.focus();
  await state.receive('Pode ser maior?');
  await expect(preview).toBeVisible();
  await expect(caption).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.type(' maior');
  await send.click();
  await expect(preview).toHaveCount(0);
  await expect(more).toBeFocused();
  expect(state.uploads).toHaveLength(1);
  expect(state.sends).toHaveLength(1);
  expect(state.sends[0].key).toBeTruthy();
  expect(state.sends[0].body).toEqual({
    expectedVersion: 5,
    messageType: 'image',
    content: { mediaId: 'media-1', caption: 'Arte da frente maior' },
    reason: 'Envio humano de anexo',
  });
  expect(state.outbound()).toHaveLength(1);
});

for (const order of ['before', 'after'])
  test(`MED-08 an upload refused by a version seen ${order} the refusal goes up again by itself`, async ({
    page,
  }) => {
    const state = await setup(page);
    const { alert, caption, send } = controls(page);
    const upload = gate();
    state.network.upload = upload.wait;
    await page.getByLabel('Arquivo para anexar').setInputFiles(png);
    await caption.fill('Escrita durante o carregamento');
    await expect.poll(() => state.uploads.length).toBe(1);
    if (order === 'before') {
      await state.receive('Mensagem no meio');
      upload.open();
    } else {
      state.customerWrites('Mensagem no meio');
      upload.open();
      await expect(alert).toContainText('Tente carregar novamente');
      await state.announce();
    }
    await expect(send).toBeEnabled();
    await expect(alert).toHaveCount(0);
    await expect(caption).toHaveValue('Escrita durante o carregamento');
    await expect(caption).toBeFocused();
    expect(state.uploads.map((item) => item.version)).toEqual([4, 5]);
    expect(state.uploads[0].key).not.toBe(state.uploads[1].key);
    expect(state.sends).toHaveLength(0);
    await send.click();
    await expect(caption).toHaveCount(0);
    expect(state.sends).toHaveLength(1);
    expect(state.sends[0].body).toMatchObject({
      expectedVersion: 5,
      content: {
        mediaId: 'media-2',
        caption: 'Escrita durante o carregamento',
      },
    });
    expect(state.outbound()).toHaveLength(1);
  });

test('MED-08 a 409 without confirmed refusal waits for an explicit upload retry', async ({
  page,
}) => {
  const state = await setup(page);
  const { alert, caption, send } = controls(page);
  const upload = gate();
  state.network.upload = upload.wait;
  state.network.genericUploadConflict = true;
  await page.getByLabel('Arquivo para anexar').setInputFiles(png);
  await caption.fill('Legenda preservada');
  await expect.poll(() => state.uploads.length).toBe(1);
  await state.receive('Mensagem durante o carregamento');
  upload.open();
  await expect(alert).toContainText('Tente carregar novamente');
  await expect(caption).toHaveValue('Legenda preservada');
  await expect(send).toBeDisabled();
  expect(state.uploads).toHaveLength(1);
  expect(state.sends).toHaveLength(0);
});

test('MED-08 an upload that keeps losing to new messages stops and asks', async ({
  page,
}) => {
  const state = await setup(page);
  const { alert, caption, send } = controls(page);
  let upload = gate();
  state.network.upload = upload.wait;
  await page.getByLabel('Arquivo para anexar').setInputFiles(png);
  await caption.fill('Arquivo grande');
  for (let count = 1; count <= 4; count++) {
    await expect.poll(() => state.uploads.length).toBe(count);
    await state.receive(`Mensagem ${count} da rajada`);
    const refused = upload;
    upload = gate();
    state.network.upload = upload.wait;
    refused.open();
  }
  await expect(alert).toContainText('Tente carregar novamente');
  expect(state.uploads).toHaveLength(4);
  await expect(caption).toHaveValue('Arquivo grande');
  upload.open();
  await page
    .getByRole('button', { name: 'Tentar carregar novamente' })
    .press('Enter');
  await expect(send).toBeEnabled();
  expect(state.uploads.at(-1)?.version).toBe(8);
  expect(state.sends).toHaveLength(0);
});

test('MED-06 the live event of the own send arriving first neither clears nor repeats it', async ({
  page,
}) => {
  const state = await setup(page);
  const { caption, more, preview, send } = controls(page);
  await attach(page, 'Prova da estampa');
  const response = gate();
  state.network.response = response.wait;
  await send.click();
  await expect.poll(() => state.outbound().length).toBe(1);
  await state.announce();
  await expect(
    page.locator('.thread').getByText('Prova da estampa'),
  ).toBeVisible();
  // Accepted but not answered yet: still the same send, with nothing to press.
  await expect(preview).toBeVisible();
  await expect(caption).toBeDisabled();
  await expect(page.getByText('Enviando anexo…')).toBeVisible();
  expect(state.sends).toHaveLength(1);
  response.open();
  await expect(preview).toHaveCount(0);
  await expect(more).toBeFocused();
  expect(state.sends).toHaveLength(1);
  expect(state.outbound()).toHaveLength(1);
});

test('MED-06 a lost response is retried with the same key and body under newer versions', async ({
  page,
}) => {
  const state = await setup(page);
  const { alert, caption, preview, retry, send } = controls(page);
  await attach(page, 'Prova da estampa');
  state.network.lose = 'response';
  await send.click();
  await expect(alert).toContainText('Não foi possível confirmar o envio');
  await state.announce();
  await expect(
    page.locator('.thread').getByText('Prova da estampa'),
  ).toBeVisible();
  await state.receive('Recebi, obrigada');
  await expect(retry).toBeFocused();
  await expect(caption).toBeDisabled();
  await expect(caption).toHaveValue('Prova da estampa');
  expect(state.sends).toHaveLength(1);
  state.network.lose = '';
  await page.keyboard.press('Enter');
  await expect(preview).toHaveCount(0);
  expect(state.uploads).toHaveLength(1);
  expect(state.sends).toHaveLength(2);
  expect(state.sends[1]).toEqual(state.sends[0]);
  expect(state.sends[1].body.expectedVersion).toBe(4);
  expect(state.outbound()).toHaveLength(1);
});

test('MED-06 a request that never arrived asks for a new explicit send of the same media', async ({
  page,
}) => {
  const state = await setup(page);
  const { alert, caption, preview, retry, send } = controls(page);
  await attach(page, 'Prova da estampa');
  state.network.lose = 'request';
  await send.click();
  await expect(alert).toContainText('Não foi possível confirmar o envio');
  state.network.lose = '';
  await state.receive('Ainda está aí?');
  await retry.click();
  await expect(alert).toContainText('Confira no histórico');
  expect(state.sends).toHaveLength(2);
  expect(state.sends[1]).toEqual(state.sends[0]);
  expect(state.outbound()).toHaveLength(0);
  // Nothing leaves by itself after a definitive refusal.
  await expect(caption).toBeEnabled();
  await expect(caption).toHaveValue('Prova da estampa');
  await expect(send).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(preview).toHaveCount(0);
  expect(state.uploads).toHaveLength(1);
  expect(state.sends).toHaveLength(3);
  expect(state.sends[2].key).not.toBe(state.sends[0].key);
  expect(state.sends[2].body).toEqual({
    ...state.sends[0].body,
    expectedVersion: 5,
  });
  expect(state.outbound()).toHaveLength(1);
});

test('MED-08 a send refused by a message the page had not seen keeps the draft and asks again', async ({
  page,
}) => {
  const state = await setup(page);
  const { alert, caption, preview, send } = controls(page);
  await attach(page, 'Arte final');
  state.customerWrites('Espera, mudei de ideia');
  await send.click();
  await expect(
    page.getByRole('button', { name: 'Envio indisponível' }),
  ).toBeDisabled();
  await state.announce();
  await expect(alert).toHaveText(
    'O anexo não foi enviado porque a conversa mudou. Confira as mensagens novas e envie de novo.',
  );
  await expect(
    page.locator('.thread').getByText('Espera, mudei de ideia'),
  ).toBeVisible();
  await expect(send).toBeFocused();
  expect(state.sends).toHaveLength(1);
  expect(state.outbound()).toHaveLength(0);
  await caption.fill('Arte final revisada');
  await send.click();
  await expect(preview).toHaveCount(0);
  expect(state.uploads).toHaveLength(1);
  expect(state.sends).toHaveLength(2);
  expect(state.sends[1].body).toMatchObject({
    expectedVersion: 5,
    content: { mediaId: 'media-1', caption: 'Arte final revisada' },
  });
  expect(state.outbound()).toHaveLength(1);
});

for (const change of ['switch', 'transfer', 'close'])
  for (const draft of ['recording', 'audio', 'attachment'])
    test(`MED-08/13 ${change} still drops the ${draft} without sending`, async ({
      page,
    }) => {
      await fakeMicrophone(page);
      const state = await setup(page);
      const { audio, preview, record, send, stop } = controls(page);
      if (draft === 'attachment') await attach(page, 'Não enviar');
      else {
        await record.click();
        await expect(stop).toBeVisible();
        if (draft === 'audio') {
          await stop.click();
          await expect(send).toBeEnabled();
        }
      }
      if (change === 'switch')
        await page
          .getByRole('button', { name: /Cliente sintético 2/u })
          .click();
      else {
        state.current.version += 1;
        if (change === 'close') state.current.state = 'sem_lead';
        else state.current.assignedUser.id = 'seller-2';
        await state.announce();
        await expect(page.getByLabel('Arquivo para anexar')).toBeDisabled();
      }
      for (const control of [audio, preview, send, stop])
        await expect(control).toHaveCount(0);
      if (draft !== 'attachment') expect(await microphoneStops(page)).toBe(1);
      expect(state.sends).toHaveLength(0);
    });

test('INBOX-RD-05 on a phone the empty field keeps one line while recording', async ({
  page,
}) => {
  await fakeMicrophone(page);
  await setup(page);
  await page.locator('.conversation-row[aria-current="true"]').click();
  await page.setViewportSize({ width: 390, height: 844 });
  const field = page.getByRole('textbox', { name: 'Responder', exact: true });
  await controls(page).record.click();
  await expect(controls(page).stop).toBeVisible();
  expect((await field.boundingBox())?.height).toBeLessThanOrEqual(48);
});
