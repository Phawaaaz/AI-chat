import { accessCodePattern, keyPattern, messageLimit, modelIdPattern, providers } from './providers.js';

const icons = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  bubble: '<path d="M20 11.5a7.9 7.9 0 0 1-8 7.5 9 9 0 0 1-2.8-.4L5 20l1.1-3.4A7.1 7.1 0 0 1 4 11.5 7.8 7.8 0 0 1 12 4a7.8 7.8 0 0 1 8 7.5Z"/><path d="M8 11.5h8"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="m9 3-.7 2.4L6 6.7l-2.4-.5-1.5 2.6 1.7 1.9v2.6l-1.7 1.9 1.5 2.6 2.4-.5 2.3 1.3L9 21h3l.7-2.4 2.3-1.3 2.4.5 1.5-2.6-1.7-1.9v-2.6l1.7-1.9-1.5-2.6-2.4.5-2.3-1.3L12 3Z" transform="translate(1.5)"/>',
  'arrow-up': '<path d="M12 20V5m-6 6 6-6 6 6"/>',
  'north-east': '<path d="M6 18 18 6M8 6h10v10"/>',
  'chevron-right': '<path d="m9 6 6 6-6 6"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="1.5" fill="currentColor" stroke="none"/>',
  eye: '<path d="M2 12c2.8-4.2 6.2-6.2 10-6.2s7.2 2 10 6.2c-2.8 4.2-6.2 6.2-10 6.2S4.8 16.2 2 12Z"/><circle cx="12" cy="12" r="2.5"/>',
  'eye-off': '<path d="m4 4 16 16M9.7 6.1a9.4 9.4 0 0 1 2.3-.3c3.8 0 7.2 2 10 6.2a18 18 0 0 1-3.2 3.6m-3.5 2a10 10 0 0 1-3.3.6c-3.8 0-7.2-2-10-6.2a18 18 0 0 1 4-4.2"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10h.01"/>',
  trash: '<path d="M4 6h16m-10 0V4h4v2M6 6l1 14h10l1-14M10 10v6m4-6v6"/>',
};

const $ = id => document.getElementById(id);
const prompt = $('prompt');
const dialog = $('settings');
const providerSelect = $('provider');
const apiKeyField = $('api-key');
const modelField = $('model');
const viewport = $('viewport');
const main = document.querySelector('main');
const historyKey = 'relay-chat-history-v1';
const mobile = window.matchMedia('(max-width: 760px)');
const saved = loadHistory();
const chats = saved.chats;
const connections = new Map();
let activeId = saved.activeId;
let connection = null;
let hosted = null;
let accessCode = '';
let deploymentError = '';
let pending = null;
const errors = new Map();

function setIcon(element, name) {
  element.dataset.icon = name;
  element.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icons[name] + '</svg>';
}

function makeIcon(name, className) {
  const element = document.createElement('span');
  if (className) element.className = className;
  setIcon(element, name);
  return element;
}

for (const element of document.querySelectorAll('[data-icon]')) setIcon(element, element.dataset.icon);
for (const [id, provider] of Object.entries(providers)) {
  providerSelect.append(new Option(provider.name, id));
}

function loadHistory() {
  try {
    const stored = JSON.parse(localStorage.getItem(historyKey));
    if (Array.isArray(stored?.chats)) {
      const valid = stored.chats.filter(chat =>
        typeof chat?.id === 'string' && typeof chat.title === 'string' && Array.isArray(chat.messages) &&
        chat.messages.every(message => ['user', 'assistant'].includes(message?.role) && typeof message.content === 'string'));
      return { chats: valid.slice(0, 30), activeId: stored.activeId };
    }
  } catch {
    // A blocked or unreadable browser store still allows chats in memory.
  }
  return { chats: [], activeId: null };
}

function saveHistory() {
  try {
    localStorage.setItem(historyKey, JSON.stringify({ chats: chats.slice(0, 30), activeId }));
  } catch {
    // Conversations remain accessible until this tab is closed.
  }
}

function currentChat() {
  return chats.find(chat => chat.id === activeId);
}

function selectChat(id) {
  activeId = id;
  clearPrompt();
  saveHistory();
  render(true);
  closeSidebar();
  if (!mobile.matches) prompt.focus();
}

function renderHistory() {
  $('history-empty').hidden = chats.length > 0;
  const list = $('history-list');
  list.replaceChildren();
  for (const chat of chats) {
    const item = document.createElement('li');
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'history-item';
    open.title = chat.title;
    if (chat.id === activeId) open.setAttribute('aria-current', 'true');
    const title = document.createElement('span');
    title.textContent = chat.title;
    open.append(makeIcon('bubble'), title);
    open.addEventListener('click', () => selectChat(chat.id));

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'icon-button delete-chat';
    remove.setAttribute('aria-label', 'Delete conversation: ' + chat.title);
    setIcon(remove, 'trash');
    remove.addEventListener('click', () => {
      if (!window.confirm('Delete this conversation from this browser?')) return;
      if (pending?.chatId === chat.id) pending.controller.abort();
      chats.splice(chats.indexOf(chat), 1);
      errors.delete(chat.id);
      if (activeId === chat.id) selectChat(null);
      else {
        saveHistory();
        render();
      }
    });
    item.append(open, remove);
    list.append(item);
  }
}

function renderConnection() {
  const config = connection && providers[connection.provider];
  $('connection-heading').textContent = config?.name || 'API provider';
  $('connection-status').textContent = hosted
    ? (accessCode ? 'Access code added' : 'Access code required')
    : (config ? 'Key added' : 'No key added');
  $('model-label').textContent = config ? (config.model === connection.model ? config.label : connection.model) : 'Select a model';
  $('setup-prompt').hidden = Boolean(config);
}

async function loadDeployment() {
  try {
    const response = await fetch('/api/chat');
    if (!response.ok) throw new Error('Configuration request failed');
    const config = await response.json();
    if (config.mode === 'local') return;
    if (config.mode !== 'hosted') throw new Error('Configuration mode is invalid');
    hosted = config;
    providerSelect.replaceChildren(...config.providers.map(id => new Option(providers[id].name, id)));
    $('credential-note').textContent = 'The provider key stays on the server.';
    $('credential-label').textContent = 'Access code';
    apiKeyField.placeholder = 'Enter your app access code';
    apiKeyField.maxLength = 128;
    $('remove-key').textContent = 'Clear access code';
    $('key-link').hidden = true;
    $('setup-link').textContent = 'Enter the access code';
    if (!config.ready) {
      deploymentError = 'Add a provider API key and an access code in Vercel to enable chat.';
    }
  } catch {
    deploymentError = 'Could not load API settings. Refresh Relay and try again.';
  }
  if (deploymentError) {
    $('setup-link').hidden = true;
    $('setup-copy').textContent = deploymentError;
  }
  renderConnection();
}

function appendInline(target, text) {
  const parts = text.split(/(\*\*[^*]+\*\*|\x60[^\x60]+\x60)/g);
  parts.forEach((part, index) => {
    if (index % 2 === 0) {
      target.append(part);
    } else {
      const bold = part.startsWith('**');
      const element = document.createElement(bold ? 'strong' : 'code');
      element.textContent = bold ? part.slice(2, -2) : part.slice(1, -1);
      target.append(element);
    }
  });
}

function renderReply(target, content) {
  const fence = String.fromCharCode(96).repeat(3);
  const lines = content.split('\n');
  let paragraph = null;
  let list = null;
  let code = null;
  for (const line of lines) {
    if (line.trimStart().startsWith(fence)) {
      if (code) {
        code = null;
      } else {
        const block = document.createElement('pre');
        code = document.createElement('code');
        block.append(code);
        target.append(block);
      }
      paragraph = null;
      list = null;
    } else if (code) {
      code.textContent += (code.textContent ? '\n' : '') + line;
    } else if (!line.trim()) {
      paragraph = null;
      list = null;
    } else if (/^#{1,6}\s/.test(line)) {
      const heading = document.createElement('h3');
      appendInline(heading, line.replace(/^#+\s+/, ''));
      target.append(heading);
      paragraph = null;
      list = null;
    } else if (/^\s*[-*]\s/.test(line)) {
      if (!list) {
        list = document.createElement('ul');
        target.append(list);
      }
      const item = document.createElement('li');
      appendInline(item, line.replace(/^\s*[-*]\s+/, ''));
      list.append(item);
      paragraph = null;
    } else {
      if (paragraph) paragraph.append('\n');
      else {
        paragraph = document.createElement('p');
        target.append(paragraph);
      }
      appendInline(paragraph, line);
      list = null;
    }
  }
}

function makeMessage(message, streaming = false) {
  const user = message.role === 'user';
  const row = document.createElement('article');
  row.className = user ? 'message message-user' : 'message';
  const avatar = document.createElement('span');
  avatar.className = 'avatar';
  avatar.setAttribute('aria-hidden', 'true');
  avatar.textContent = user ? 'Y' : 'R';
  const body = document.createElement('div');
  body.className = 'message-main';
  const label = document.createElement('div');
  label.className = 'message-name';
  label.textContent = user ? 'You' : 'Relay';
  if (!user && message.model) {
    const model = document.createElement('small');
    model.textContent = message.model;
    label.append(model);
  }
  const text = document.createElement('div');
  text.className = 'message-text';
  if (streaming) {
    text.id = 'streaming-text';
    text.classList.add('streaming');
    text.classList.toggle('waiting', !message.content);
    text.textContent = message.content || 'Waiting for a reply…';
  } else if (user) {
    text.textContent = message.content;
  } else {
    renderReply(text, message.content);
  }
  body.append(label, text);
  row.append(avatar, body);
  return row;
}

function renderThread(scroll = false) {
  const chat = currentChat();
  $('page-title').textContent = chat?.title || 'Chat';
  main.toggleAttribute('data-empty', !chat);
  $('home').hidden = Boolean(chat);
  $('thread').hidden = !chat;
  if (!chat) {
    viewport.scrollTop = 0;
    return;
  }
  const stream = pending?.chatId === chat.id ? pending : null;
  const messages = chat.messages.map(message => makeMessage(message));
  if (stream) messages.push(makeMessage({ role: 'assistant', model: stream.label, content: stream.text }, true));
  $('messages').replaceChildren(...messages);
  const waiting = chat.messages.at(-1)?.role === 'user' && !stream;
  $('thread-alert').hidden = !waiting;
  $('thread-error').textContent = waiting ? errors.get(chat.id) || 'This message is waiting for a reply.' : '';
  $('retry').disabled = Boolean(pending);
  if (scroll) viewport.scrollTop = viewport.scrollHeight;
}

function renderControls() {
  const inThisChat = pending && pending.chatId === activeId;
  $('send').hidden = Boolean(inThisChat);
  $('stop').hidden = !inThisChat;
  $('send').disabled = Boolean(pending) || !prompt.value.trim();
}

function render(scroll = false) {
  renderHistory();
  renderConnection();
  renderThread(scroll);
  renderControls();
}

function setFieldVisibility(visible) {
  apiKeyField.type = visible ? 'text' : 'password';
  const toggle = $('key-toggle');
  setIcon(toggle, visible ? 'eye-off' : 'eye');
  toggle.setAttribute('aria-label', (visible ? 'Hide ' : 'Show ') + (hosted ? 'access code' : 'API key'));
  toggle.setAttribute('aria-pressed', String(visible));
}

function loadProviderFields() {
  const provider = providers[providerSelect.value];
  const existing = connections.get(providerSelect.value);
  apiKeyField.value = hosted ? accessCode : (existing?.apiKey || '');
  modelField.value = existing?.model || provider.model;
  $('key-link').href = provider.keys;
  $('remove-key').hidden = hosted ? !accessCode : !existing;
  $('settings-error').hidden = true;
  setFieldVisibility(false);
}

async function openSettings() {
  await deploymentLoaded;
  if (dialog.open) return;
  $('settings-fields').hidden = Boolean(deploymentError);
  $('settings-footer').hidden = Boolean(deploymentError);
  if (deploymentError) $('settings-description').textContent = deploymentError;
  else {
    $('settings-description').textContent = hosted
      ? 'Enter the app access code and choose a model.'
      : 'Choose the provider that issued your key.';
    providerSelect.value = connection?.provider || providerSelect.options[0].value;
    loadProviderFields();
  }
  dialog.showModal();
}

function closeSettings() {
  apiKeyField.value = '';
  setFieldVisibility(false);
  dialog.close();
}

function closeSidebar() {
  $('sidebar').classList.remove('is-open');
  $('sidebar-backdrop').hidden = true;
  $('sidebar-toggle').setAttribute('aria-expanded', 'false');
  main.inert = false;
}

function closeSidebarAndFocus() {
  closeSidebar();
  $('sidebar-toggle').focus();
}

function clearPrompt() {
  prompt.value = '';
  resizePrompt();
}

function resizePrompt() {
  prompt.rows = Math.max(2, Math.min(6, prompt.value.split('\n').length));
  renderControls();
}

function buildContext(messages) {
  const context = [];
  let size = 0;
  const encoder = new TextEncoder();
  for (const message of messages.slice(-30).reverse()) {
    const content = message.content.slice(0, messageLimit);
    size += encoder.encode(JSON.stringify(content)).byteLength;
    if (size > 340_000) break;
    context.unshift({ role: message.role, content });
  }
  while (context[0]?.role === 'assistant') context.shift();
  return context;
}

async function receiveReply(response, stream) {
  if (!response.ok) {
    const data = await response.json();
    throw new Error(data.error || 'Relay could not send this message.');
  }
  if (!response.body) throw new Error('The reply was interrupted. You can retry the message.');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let complete = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (!line) continue;
        const event = JSON.parse(line);
        if (event.error) throw new Error(event.error);
        if (event.done) complete = true;
        if (typeof event.text !== 'string') continue;
        stream.text += event.text;
        const block = $('streaming-text');
        if (activeId === stream.chatId && block) {
          const nearBottom = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 90;
          block.textContent = stream.text;
          block.classList.remove('waiting');
          if (nearBottom) viewport.scrollTop = viewport.scrollHeight;
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!complete || !stream.text.trim()) throw new Error('The reply was interrupted. You can retry the message.');
}

async function startReply(chat) {
  if (!connection || pending || !chat) return;
  const config = connection;
  errors.delete(chat.id);
  const provider = providers[config.provider];
  const label = config.model === provider.model ? provider.label : config.model;
  const stream = { chatId: chat.id, controller: new AbortController(), text: '', label };
  pending = stream;
  render(true);
  $('reply-status').textContent = 'Waiting for a reply.';
  try {
    const body = { provider: config.provider, model: config.model, messages: buildContext(chat.messages) };
    const headers = { 'Content-Type': 'application/json' };
    if (hosted) headers.Authorization = 'Bearer ' + accessCode;
    else body.apiKey = config.apiKey;
    const response = await fetch('/api/chat', {
      method: 'POST',
      signal: stream.controller.signal,
      headers,
      body: JSON.stringify(body),
    });
    await receiveReply(response, stream);
    if (chats.includes(chat)) {
      chat.messages.push({ role: 'assistant', content: stream.text, model: label });
      saveHistory();
    }
    $('reply-status').textContent = 'Reply received.';
  } catch (error) {
    const message = stream.controller.signal.aborted ? 'Response stopped. You can retry the message.'
      : error instanceof TypeError || error instanceof SyntaxError ? 'Could not read the reply from Relay. Check that the local app is still running and retry.'
      : error.message;
    if (chats.includes(chat)) errors.set(chat.id, message);
    $('reply-status').textContent = '';
  } finally {
    pending = null;
    const nearBottom = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 90;
    render(activeId === chat.id && nearBottom);
  }
}

document.querySelectorAll('[data-open-settings]').forEach(button => button.addEventListener('click', openSettings));
$('settings-close').addEventListener('click', closeSettings);
dialog.addEventListener('cancel', event => {
  event.preventDefault();
  closeSettings();
});
providerSelect.addEventListener('change', loadProviderFields);
$('key-toggle').addEventListener('click', () => setFieldVisibility(apiKeyField.type === 'password'));
$('remove-key').addEventListener('click', () => {
  if (hosted) {
    accessCode = '';
    connection = null;
  } else {
    const provider = providerSelect.value;
    connections.delete(provider);
    if (connection?.provider === provider) connection = connections.values().next().value || null;
  }
  closeSettings();
  renderConnection();
});
$('settings-form').addEventListener('submit', event => {
  event.preventDefault();
  const apiKey = apiKeyField.value.trim();
  const model = modelField.value.trim();
  let error = '';
  const credentialValid = (hosted ? accessCodePattern : keyPattern).test(apiKey);
  if (!credentialValid) error = hosted
    ? 'Enter an access code with 16 to 128 characters and no spaces.'
    : 'Paste an API key without spaces or line breaks.';
  else if (!modelIdPattern.test(model)) error = 'Enter a model ID without spaces.';
  if (error) {
    $('settings-error').textContent = error;
    $('settings-error').hidden = false;
    (credentialValid ? modelField : apiKeyField).focus();
    return;
  }
  connection = { provider: providerSelect.value, model };
  if (hosted) accessCode = apiKey;
  else connection.apiKey = apiKey;
  connections.set(connection.provider, connection);
  closeSettings();
  renderConnection();
  prompt.focus();
});

$('sidebar-toggle').addEventListener('click', () => {
  $('sidebar').classList.add('is-open');
  $('sidebar-backdrop').hidden = false;
  $('sidebar-toggle').setAttribute('aria-expanded', 'true');
  main.inert = true;
  $('sidebar-close').focus();
});
$('sidebar-close').addEventListener('click', closeSidebarAndFocus);
$('sidebar-backdrop').addEventListener('click', closeSidebarAndFocus);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !dialog.open && $('sidebar').classList.contains('is-open')) closeSidebarAndFocus();
});
mobile.addEventListener('change', closeSidebar);

$('new-chat').addEventListener('click', () => selectChat(null));
$('stop').addEventListener('click', () => pending?.controller.abort());
$('retry').addEventListener('click', () => {
  if (!connection) openSettings();
  else startReply(currentChat());
});

prompt.addEventListener('input', resizePrompt);
prompt.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  if (!$('send').disabled) $('composer-form').requestSubmit();
});
$('composer-form').addEventListener('submit', event => {
  event.preventDefault();
  const content = prompt.value.trim();
  if (!content || pending) return;
  if (!connection) {
    openSettings();
    return;
  }
  let chat = currentChat();
  if (!chat) {
    const title = Array.from(content.replace(/\s+/g, ' '));
    chat = {
      id: crypto.randomUUID(),
      title: title.slice(0, 58).join('') + (title.length > 58 ? '…' : ''),
      messages: [],
    };
    chats.unshift(chat);
    if (chats.length > 30) errors.delete(chats.pop().id);
    activeId = chat.id;
  }
  chat.messages.push({ role: 'user', content });
  clearPrompt();
  saveHistory();
  startReply(chat);
});

const deploymentLoaded = loadDeployment();
render(true);
