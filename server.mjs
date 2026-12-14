import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { keyPattern, messageLimit, modelIdPattern, providers } from './public/providers.js';

const host = '127.0.0.1';
const bodyLimit = 450_000;
const outputLimit = 180_000;
const endpoints = {
  openai: 'https://api.openai.com/v1/chat/completions',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  anthropic: 'https://api.anthropic.com/v1/messages',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
};

const assets = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/providers.js': ['providers.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
};

const securityHeaders = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
};

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function readChat(req) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new RequestError(415, 'Send a JSON request.');
  }
  if (Number(req.headers['content-length']) > bodyLimit) {
    throw new RequestError(413, 'This conversation is too large. Start a new chat.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > bodyLimit) {
      req.resume();
      throw new RequestError(413, 'This conversation is too large. Start a new chat.');
    }
    chunks.push(chunk);
  }
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RequestError(400, 'The chat request is invalid.');
  }
  const { provider, apiKey, model, messages } = data ?? {};
  if (typeof provider !== 'string' || !Object.hasOwn(providers, provider)) {
    throw new RequestError(400, 'Select a supported provider.');
  }
  if (typeof apiKey !== 'string' || !keyPattern.test(apiKey)) {
    throw new RequestError(400, 'Enter your API key in API settings.');
  }
  if (typeof model !== 'string' || !modelIdPattern.test(model)) {
    throw new RequestError(400, 'Enter a valid model ID in API settings.');
  }
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 30 ||
    messages[0]?.role !== 'user' || messages.at(-1)?.role !== 'user' || messages.some(message =>
      !['user', 'assistant'].includes(message?.role) || typeof message.content !== 'string' ||
      !message.content.trim() || message.content.length > messageLimit)) {
    throw new RequestError(400, 'The message or conversation is invalid.');
  }
  return {
    provider, apiKey, model,
    messages: messages.map(({ role, content }) => ({ role, content })),
  };
}

function providerError(status, provider, code) {
  const name = providers[provider].name;
  if (code === 'insufficient_quota' || code === 'billing_error' || status === 402) {
    return `Check your API credits or billing with ${name}, then retry.`;
  }
  if (status === 401 || status === 403) return `${name} rejected the request. Check your API key and account permissions.`;
  if (code === 'model_not_found' || status === 404) return `That model is unavailable to your ${name} account. Try another model ID in API settings.`;
  if (status === 429) return `${name} reached a rate or quota limit. Check your usage or retry in a moment.`;
  if (status === 400 || status === 422) return `${name} could not use this model or message. Check the model ID or try a shorter chat.`;
  if (status >= 500) return `${name} is temporarily unavailable. Try again in a moment.`;
  return `The request to ${name} failed. Check your connection and retry.`;
}

async function* readEventData(body) {
  const decoder = new TextDecoder();
  let buffer = '';
  let data = [];
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    if (buffer.length > bodyLimit) throw new Error('Provider event too large');
    let lineEnd;
    while ((lineEnd = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, lineEnd).replace(/\r$/, '');
      buffer = buffer.slice(lineEnd + 1);
      if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      if (line === '' && data.length) {
        yield data.join('\n');
        data = [];
      }
    }
  }
  buffer += decoder.decode();
  if (buffer.startsWith('data:')) data.push(buffer.slice(5).replace(/^ /, ''));
  if (data.length) yield data.join('\n');
}

async function forwardChat(req, res, fetchProvider) {
  const { provider, apiKey, model, messages } = await readChat(req);
  const anthropic = provider === 'anthropic';
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]);
  res.once('close', () => controller.abort());

  const headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream' };
  const payload = { model, messages, stream: true };
  if (anthropic) {
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
    payload.max_tokens = 8192;
  } else {
    headers.Authorization = `Bearer ${apiKey}`;
    if (provider === 'openai') payload.store = false;
  }

  let outputSize = 0;
  try {
    const upstream = await fetchProvider(endpoints[provider], {
      method: 'POST', redirect: 'error', signal, headers, body: JSON.stringify(payload),
    });
    if (!upstream.ok) {
      let code;
      try {
        code = (await upstream.json())?.error?.code;
      } catch {
        // A gateway may return a plain text or HTML error.
      }
      const status = upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502;
      throw new RequestError(status, providerError(upstream.status, provider, code));
    }
    if (!upstream.body || !upstream.headers.get('content-type')?.includes('text/event-stream')) {
      throw new RequestError(502, 'The provider sent an unexpected response. Try a model that supports streaming chat.');
    }

    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' });
    res.flushHeaders();
    let finished = false;
    for await (const data of readEventData(upstream.body)) {
      if (data === '[DONE]') {
        finished = true;
        break;
      }
      const event = JSON.parse(data);
      if (event.error || event.type === 'error') {
        throw new RequestError(502, providerError(Number(event.error?.code) || 502, provider, event.error?.code));
      }
      if (anthropic && event.type === 'message_stop') {
        finished = true;
        break;
      }
      const choice = event.choices?.[0];
      if (choice?.finish_reason && choice.finish_reason !== 'error') finished = true;
      if (choice?.finish_reason === 'error') {
        throw new RequestError(502, providerError(502, provider));
      }
      const text = anthropic
        ? (event.delta?.type === 'text_delta' ? event.delta.text : undefined)
        : choice?.delta?.content;
      if (typeof text !== 'string' || !text) continue;
      outputSize += text.length;
      if (outputSize > outputLimit) throw new RequestError(502, 'The response reached the display limit. Try asking for a shorter reply.');
      if (!res.write(JSON.stringify({ text }) + '\n')) await once(res, 'drain', { signal });
    }
    if (!finished) throw new RequestError(502, 'The reply was interrupted. You can retry the message.');
    if (!outputSize) throw new RequestError(502, 'The model returned no text. Try a different prompt or model.');
    res.end('{"done":true}\n');
  } catch (error) {
    if (res.destroyed) return;
    const safe = error instanceof RequestError
      ? error
      : new RequestError(502, signal.aborted
        ? 'The provider took too long to respond. Try again.'
        : `Could not reach ${providers[provider].name}. Check your internet connection and retry.`);
    if (res.headersSent) res.end(JSON.stringify({ error: safe.message }) + '\n');
    else sendJson(res, safe.status, { error: safe.message });
  }
}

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
      if (req.url === '/api/chat' && req.method === 'POST') {
        if (req.headers.origin !== `http://${req.headers.host}` ||
          (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) {
          sendJson(res, 403, { error: 'Open Relay from this browser tab to send messages.' });
          return;
        }
        await forwardChat(req, res, fetchProvider);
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
    } catch (error) {
      if (!res.destroyed) sendJson(res, error instanceof RequestError ? error.status : 500, {
        error: error instanceof RequestError ? error.message : 'Relay could not complete the request.',
      });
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
