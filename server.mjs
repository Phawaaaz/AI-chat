import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { handleChat, securityHeaders, sendJson } from './lib/chat.mjs';

const host = '127.0.0.1';
const assets = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/providers.js': ['providers.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
};

export function createRelayServer(fetchProvider = globalThis.fetch) {
  return createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, async (req, res) => {
    for (const [name, value] of Object.entries(securityHeaders)) res.setHeader(name, value);
    const port = req.socket.localPort;
    const hosts = [`${host}:${port}`, `localhost:${port}`];
    if (!hosts.includes(req.headers.host)) {
      sendJson(res, 403, { error: 'Open Relay using its local address.' });
      return;
    }

    try {
      if (req.url === '/api/chat') {
        await handleChat(req, res, { fetchProvider });
        return;
      }
      const asset = Object.hasOwn(assets, req.url) ? assets[req.url] : null;
      if (asset && ['GET', 'HEAD'].includes(req.method)) {
        const content = await readFile(new URL(`./public/${asset[0]}`, import.meta.url));
        res.writeHead(200, { 'Content-Type': asset[1], 'Content-Length': content.length });
        res.end(req.method === 'HEAD' ? undefined : content);
        return;
      }
      sendJson(res, 404, { error: 'Page not found.' });
    } catch {
      if (!res.destroyed) sendJson(res, 500, { error: 'Relay could not complete the request.' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 4317);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    console.error('Set PORT to a number between 1024 and 65535.');
    process.exit(1);
  }
  const server = createRelayServer();
  server.once('error', error => {
    console.error(error.code === 'EADDRINUSE'
      ? `Port ${port} is busy. Try PORT=4318 npm start.`
      : `Relay could not start its local server (${error.code || 'unknown error'}).`);
    process.exitCode = 1;
  });
  server.listen(port, host, () => {
    const address = `http://${host}:${port}`;
    console.log(`Relay is ready at ${address}`);
    if (process.platform === 'darwin' && process.argv.includes('--open')) {
      const browser = spawn('/usr/bin/open', [address], { stdio: 'ignore' });
      browser.once('error', () => console.error(`Open ${address} in your browser.`));
    }
  });
}
