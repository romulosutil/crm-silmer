import { createServer } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { tool } from './common.mjs';
const base = await realpath(resolve(tool, 'dist'));
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};
createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://127.0.0.1:4400');
    const path = await realpath(
      resolve(
        base,
        '.' +
          decodeURIComponent(url.pathname) +
          (url.pathname.endsWith('/') ? 'index.html' : ''),
      ),
    );
    if (
      !path.startsWith(base + sep) ||
      !['GET', 'HEAD'].includes(request.method)
    )
      throw new Error('NOT_FOUND');
    response.writeHead(200, {
      'Content-Type': types[extname(path)] ?? 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
    });
    response.end(request.method === 'HEAD' ? undefined : await readFile(path));
  } catch {
    response.writeHead(404);
    response.end('Não encontrado');
  }
}).listen(4400, '127.0.0.1', () =>
  console.log('Arquitetura Silmer: http://127.0.0.1:4400'),
);
