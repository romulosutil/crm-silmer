import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { renderOrderPdf } from '../apps/api/src/order-pdf.js';

/** @param {{close?: () => Promise<void>, pdf?: () => Promise<Buffer>}} [options] */
function browserFixture(options = {}) {
  const page = {
    setDefaultTimeout() {},
    async setContent() {},
    async emulateMedia() {},
    pdf: options.pdf ?? (async () => Buffer.from('synthetic-pdf')),
  };
  return {
    async newContext() {
      return {
        async route() {},
        async newPage() {
          return page;
        },
      };
    },
    close: options.close ?? (async () => {}),
  };
}

test('PERF-PDF-01: failed browser cleanup never permanently exhausts PDF capacity', async (t) => {
  let launches = 0;
  t.mock.method(chromium, 'launch', async () => {
    launches += 1;
    return browserFixture({
      close:
        launches <= 2
          ? async () => {
              throw new Error('SYNTHETIC_CLOSE_FAILURE');
            }
          : undefined,
    });
  });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await assert.rejects(renderOrderPdf('<p>synthetic</p>'), {
      message: 'SYNTHETIC_CLOSE_FAILURE',
    });
  }
  assert.equal(
    (await renderOrderPdf('<p>synthetic</p>')).toString(),
    'synthetic-pdf',
  );
  assert.equal(launches, 3);
});

test('PERF-PDF-01: the render limit still includes browsers awaiting cleanup', async (t) => {
  const closing = Promise.withResolvers();
  const entered = Promise.withResolvers();
  let closes = 0;
  t.mock.method(chromium, 'launch', async () =>
    browserFixture({
      async close() {
        closes += 1;
        if (closes === 2) entered.resolve(undefined);
        await closing.promise;
      },
    }),
  );
  const first = renderOrderPdf('<p>synthetic</p>');
  const second = renderOrderPdf('<p>synthetic</p>');
  try {
    await entered.promise;
    await assert.rejects(renderOrderPdf('<p>synthetic</p>'), {
      message: 'PDF_RENDER_BUSY',
      statusCode: 503,
    });
  } finally {
    closing.resolve(undefined);
    await Promise.all([first, second]);
  }
  assert.equal(
    (await renderOrderPdf('<p>synthetic</p>')).toString(),
    'synthetic-pdf',
  );
});

test('PERF-PDF-01: launch and render failures release capacity and still close a created browser', async (t) => {
  let launches = 0;
  let closes = 0;
  t.mock.method(chromium, 'launch', async () => {
    launches += 1;
    if (launches <= 2) throw new Error('SYNTHETIC_LAUNCH_FAILURE');
    return browserFixture({
      async close() {
        closes += 1;
      },
      pdf:
        launches <= 4
          ? async () => {
              throw new Error('SYNTHETIC_RENDER_FAILURE');
            }
          : undefined,
    });
  });
  for (let attempt = 0; attempt < 2; attempt += 1)
    await assert.rejects(renderOrderPdf('<p>synthetic</p>'), {
      message: 'SYNTHETIC_LAUNCH_FAILURE',
    });
  for (let attempt = 0; attempt < 2; attempt += 1)
    await assert.rejects(renderOrderPdf('<p>synthetic</p>'), {
      message: 'SYNTHETIC_RENDER_FAILURE',
    });
  assert.equal(closes, 2);
  assert.equal(
    (await renderOrderPdf('<p>synthetic</p>')).toString(),
    'synthetic-pdf',
  );
  assert.equal(closes, 3);
});
