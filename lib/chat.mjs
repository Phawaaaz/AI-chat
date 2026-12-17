import { createHash, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { accessCodePattern, keyPattern, messageLimit, modelIdPattern, providers } from '../public/providers.js';

const bodyLimit = 450_000;
const outputLimit = 180_000;
const endpoints = {
  openai: 'https://api.openai.com/v1/chat/completions',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  anthropic: 'https://api.anthropic.com/v1/messages',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
};

export const securityHeaders = {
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

export function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function readChat(req, hosted) {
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
  const { provider, model, messages } = data ?? {};
  if (typeof provider !== 'string' || !Object.hasOwn(providers, provider)) {
    throw new RequestError(400, 'Select a supported provider.');
  }
  const apiKey = hosted ? hosted.keys.get(provider) : data?.apiKey;
  if (typeof apiKey !== 'string' || !keyPattern.test(apiKey)) {
    throw new RequestError(400, hosted
      ? 'This provider is unavailable on this deployment.'
      : 'Enter your API key in API settings.');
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

async function forwardChat(req, res, fetchProvider, hosted) {
  const { provider, apiKey, model, messages } = await readChat(req, hosted);
  const anthropic = provider === 'anthropic';
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]);
  const abort = () => controller.abort();
  res.once('close', abort);
  req.once('error', abort);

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
  } finally {
    req.removeListener('error', abort);
    res.removeListener('close', abort);
  }
}

const digest = value => createHash('sha256').update(value).digest();

function validAccessCode(expected, authorization) {
  const code = authorization?.startsWith('Bearer ') ? authorization.slice(7) : '';
  return accessCodePattern.test(code) && timingSafeEqual(digest(expected), digest(code));
}

export async function handleChat(req, res, { fetchProvider = globalThis.fetch, hosted } = {}) {
  for (const [name, value] of Object.entries(securityHeaders)) res.setHeader(name, value);
  const ready = hosted && accessCodePattern.test(hosted.accessCode) && hosted.keys.size > 0;
  const fetchSite = req.headers['sec-fetch-site'];

  try {
    if (req.method === 'GET') {
      if (!hosted) return sendJson(res, 200, { mode: 'local' });
      return sendJson(res, 200, { mode: 'hosted', ready, providers: [...hosted.keys.keys()] });
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      throw new RequestError(405, 'Use GET or POST on this route.');
    }

    const scheme = hosted ? 'https' : 'http';
    if (req.headers.origin !== scheme + '://' + req.headers.host || (fetchSite && fetchSite !== 'same-origin')) {
      throw new RequestError(403, 'Open Relay from this browser tab to send messages.');
    }
    if (hosted && !ready) {
      throw new RequestError(503, 'This deployment needs a provider key and an access code.');
    }
    if (hosted && !validAccessCode(hosted.accessCode, req.headers.authorization)) {
      throw new RequestError(401, 'Enter the app access code and retry.');
    }

    await forwardChat(req, res, fetchProvider, hosted);
  } catch (error) {
    if (res.destroyed) return;
    const safe = error instanceof RequestError
      ? error
      : new RequestError(500, 'Relay could not complete the request.');
    if (res.headersSent) res.end(JSON.stringify({ error: safe.message }) + '\n');
    else sendJson(res, safe.status, { error: safe.message });
  }
}
