import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const html = await readFile(new URL('../web/settings.html', import.meta.url), 'utf8');
const script = await readFile(new URL('../web/settings.js', import.meta.url), 'utf8');
const client = await readFile(new URL('../client/client.js', import.meta.url), 'utf8');

test('设置脚本引用的固定控件均存在于页面中', () => {
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
  const used = new Set([...script.matchAll(/\$\('([^']+)'\)/g)].map((match) => match[1]));
  for (const id of used) assert.ok(ids.has(id), '缺少页面控件：' + id);
  assert.ok(ids.has('manual-text'));
  assert.ok(ids.has('skill-dialog'));
});

test('用户技能名称及提示词通过文本节点呈现，不拼入HTML', () => {
  assert.equal(script.includes('innerHTML'), false);
  assert.equal(/on(?:click|change|input)=/i.test(html), false);
  assert.ok(script.includes('title.textContent = skill.name'));
  assert.ok(script.includes("'x-selection-toolbar-client': '1'"));
});

function loadClient(hash = '') {
  let registration; let redirected = '';
  const location = { hash, replace(value) { redirected = value; } };
  const sandbox = { window: { __ModuleLoader__: { load(value) { registration = value; } }, location }, document: { baseURI: 'http://127.0.0.1:52703/' }, URL, console: { info() {}, warn() {}, debug() {} } };
  vm.runInNewContext(client, sandbox, { filename: 'client/client.js' });
  const plugin = registration.factory((name) => { assert.equal(name, 'react'); return { createElement() {} }; });
  return { registration, plugin, getRedirect: () => redirected };
}

test('客户端仅注册主程序设置栏目，不再注册独立覆盖层', () => {
  const { registration, plugin } = loadClient();
  assert.equal(registration.id, 'dsh-selection-toolbar');
  assert.deepEqual(Array.from(plugin.inject), ['slots']);
  const slots = [];
  plugin.apply({ slots: { inject(name, generator) { for (const item of generator()) void item; }, register(info, component) { slots.push({ info, component }); return () => {}; } } });
  assert.deepEqual(slots.map((row) => row.info.name), ['settings.section']);
  assert.equal(slots[0].info.label(), 'AI 划词工具栏');
  assert.equal(typeof slots[0].component, 'function');
  assert.equal(client.includes("h('iframe'"), false);
  assert.equal(client.includes('settingsRequestedAt'), false);
});

test('旧设置hash不再把宿主页面跳出主程序设置', () => {
  const { plugin, getRedirect } = loadClient('#selection-toolbar-settings');
  plugin.apply({ slots: { inject(name, generator) { for (const item of generator()) void item; }, register() { return () => {}; } } });
  assert.equal(getRedirect(), '');
});

class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase(); this.children = []; this.value = ''; this.textContent = ''; this.className = ''; this.dataset = {}; this.attributes = new Map(); this.events = new Map(); this.disabled = false; this.hidden = false;
    this.style = { setProperty() {} };
    this.classList = { toggle: (name, enabled) => { const values = new Set(this.className.split(/\s+/).filter(Boolean)); if (enabled) values.add(name); else values.delete(name); this.className = [...values].join(' '); }, contains: (name) => this.className.split(/\s+/).includes(name) };
  }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = [...items]; if (this.tagName === 'SELECT') this.value = ''; }
  add(option) { this.children.push(option); if (this.children.length === 1) this.value = option.value; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); if (name === 'class') this.className = value; }
  getAttribute(name) { return this.attributes.get(name); }
  addEventListener(name, handler) { if (!this.events.has(name)) this.events.set(name, []); this.events.get(name).push(handler); }
  fire(name, event = {}) { return Promise.all((this.events.get(name) || []).map((handler) => handler(event))); }
  focus() { this.focused = true; }
}

const response = (value, status = 200) => ({ ok: status >= 200 && status < 300, status, async json() { return value; } });
const flush = () => new Promise((resolve) => setImmediate(resolve));
function deferred() { let resolve; let reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }

async function loadSettings({ running = true, onRun, onAction } = {}) {
  const elements = new Map(); const all = []; const calls = []; const logs = []; const timers = new Map(); let timerId = 0;
  for (const match of html.matchAll(/<([a-z][a-z0-9-]*)\b([^>]*)>/gi)) {
    const el = new Element(match[1]); const attributes = match[2];
    el.id = attributes.match(/\bid="([^"]+)"/)?.[1] || ''; el.className = attributes.match(/\bclass="([^"]+)"/)?.[1] || '';
    for (const data of attributes.matchAll(/\bdata-([a-z-]+)="([^"]+)"/g)) el.dataset[data[1].replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = data[2];
    el.hidden = /\bhidden\b/.test(attributes); el.disabled = /\bdisabled\b/.test(attributes);
    if (el.id) elements.set(el.id, el); all.push(el);
  }
  elements.get('manual-mode').value = 'read';
  const config = { enabled: true, model: '', theme: 'system', accent: '#6d5efc', toolbarScale: 1, maxSelectionLength: 12000, excludeApps: [], skills: [
    ...['translate', 'explain', 'summarize', 'ask'].map((id) => ({ id, name: { translate: '翻译', explain: '解释', summarize: '总结', ask: '问 AI' }[id], kind: 'ai', prompt: '{selection}', enabled: true, modes: ['read', 'edit'] })),
    { id: 'copy', name: '复制', kind: 'copy', prompt: '', enabled: true, modes: ['read', 'edit'] },
    { id: 'speak', name: '朗读', kind: 'speak', prompt: '', enabled: true, modes: ['read'] },
  ], readOrder: ['translate', 'explain', 'summarize', 'ask', 'copy', 'speak'], editOrder: ['translate', 'ask', 'copy'] };
  const document = { getElementById: (id) => elements.get(id), createElement: (tag) => new Element(tag), createElementNS: (_, tag) => new Element(tag), body: new Element('body'), documentElement: new Element('html'), querySelectorAll(selector) { if (selector.startsWith('.')) return all.filter((el) => el.className.split(/\s+/).includes(selector.slice(1))); const key = selector.slice(6, -1).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()); return all.filter((el) => Object.hasOwn(el.dataset, key)); } };
  const sandbox = { document, URL, AbortController, crypto: { randomUUID: () => 'test-skill-id' }, Option: class extends Element { constructor(text, value) { super('option'); this.textContent = text; this.value = value; } }, console: { info: (...values) => logs.push(values.join(' ')), warn: (...values) => logs.push(values.join(' ')) }, window: { location: { href: 'http://localhost/selection-toolbar/' }, matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {}, setTimeout(callback) { const id = ++timerId; timers.set(id, callback); return id; }, clearTimeout(id) { timers.delete(id); } }, async fetch(url, options) {
    const call = { path: url.slice('/api/selection-toolbar'.length), ...options, body: options.body ? JSON.parse(options.body) : undefined }; calls.push(call);
    if (call.path === '/state') return response({ config: structuredClone(config), clientToken: 'test-host-token', status: { running, platform: 'win32' }, models: [] });
    if (call.path === '/run') { assert.ok(onRun, '测试未授权调用模型'); return onRun(call); }
    if (call.path === '/action') { const result = onAction ? await onAction(call) : response({ accepted: true }); if (result.ok && call.body.action === 'stop') running = false; if (result.ok && call.body.action === 'start') running = true; return result; }
    throw new Error('测试未支持的请求：' + call.path);
  } };
  vm.runInNewContext(script, sandbox, { filename: 'web/settings.js' }); await flush();
  return { elements, calls, logs, timers, document };
}

test('运行中的原生程序按停止、启动顺序重启，等待中防止重复操作', async () => {
  const stop = deferred(); const ui = await loadSettings({ onAction: (call) => call.body.action === 'stop' ? stop.promise : response({ accepted: true }) });
  const pending = ui.elements.get('start-native').fire('click'); await flush();
  assert.deepEqual(ui.calls.filter((call) => call.path === '/action').map((call) => call.body.action), ['stop']);
  assert.equal(ui.elements.get('start-native').disabled, true);
  await ui.elements.get('start-native').fire('click');
  stop.resolve(response({ accepted: true })); await pending;
  assert.deepEqual(ui.calls.filter((call) => call.path === '/action').map((call) => call.body.action), ['stop', 'start']);
  assert.match(ui.elements.get('notice').textContent, /已重新启动/);
  assert.equal(ui.elements.get('start-native').disabled, false);
});

test('停止失败时不继续启动，未运行时仅发送启动', async () => {
  const ui = await loadSettings({ onAction: () => response({ error: '停止失败' }, 503) });
  await ui.elements.get('start-native').fire('click');
  assert.deepEqual(ui.calls.filter((call) => call.path === '/action').map((call) => call.body.action), ['stop']);
  assert.match(ui.elements.get('notice').textContent, /停止失败/);
  assert.equal(ui.elements.get('start-native').disabled, false);
  const stopped = await loadSettings({ running: false }); await stopped.elements.get('start-native').fire('click');
  assert.deepEqual(stopped.calls.filter((call) => call.path === '/action').map((call) => call.body.action), ['start']);
});

test('预览使用线形图标、前五项及常驻更多和设置，并响应深色主题', async () => {
  const ui = await loadSettings(); const preview = ui.elements.get('toolbar-preview');
  assert.equal(preview.children.length, 7);
  const first = preview.children[1]; assert.equal(first.children[0].tagName, 'SVG'); assert.equal(first.children[1].textContent, '翻译');
  assert.equal(first.children[0].getAttribute('aria-hidden'), 'true');
  const controls = preview.children.at(-1); assert.equal(controls.children[0].getAttribute('aria-label'), '更多技能'); assert.equal(controls.children[1].getAttribute('aria-label'), '外观与行为');
  await controls.children[0].fire('click'); assert.match(ui.elements.get('notice').textContent, /朗读/);
  ui.elements.get('theme').value = 'dark'; await ui.elements.get('theme').fire('input');
  assert.equal(ui.document.body.classList.contains('dark'), true);
  assert.equal(ui.calls.some((call) => call.path === '/run'), false);
});

test('手动测试只在点击后提交当前设置，等待完整JSON结果并以纯文本展示', async () => {
  const run = deferred(); const ui = await loadSettings({ onRun: () => run.promise });
  assert.deepEqual(ui.elements.get('manual-skill').children.map((option) => option.value), ['translate', 'explain', 'summarize', 'ask']);
  ui.elements.get('model').value = 'current-model'; await ui.elements.get('model').fire('input');
  ui.elements.get('manual-text').value = '私密测试文字'; const pending = ui.elements.get('manual-run').fire('click'); await flush();
  assert.equal(ui.elements.get('manual-run').disabled, true); assert.equal(ui.elements.get('manual-status').dataset.state, 'running'); assert.equal(ui.elements.get('manual-result').hidden, true);
  await ui.elements.get('manual-run').fire('click');
  const calls = ui.calls.filter((call) => call.path === '/run'); assert.equal(calls.length, 1); assert.equal(calls[0].method, 'POST'); assert.equal(calls[0].body.config.model, 'current-model'); assert.equal(calls[0].body.skillId, 'translate'); assert.equal(calls[0].body.text, '私密测试文字');
  assert.equal(calls[0].referrerPolicy, 'same-origin');
  assert.equal(calls[0].credentials, 'same-origin');
  assert.equal(calls[0].headers['x-selection-toolbar-client'], '1');
  assert.equal(calls[0].headers['x-selection-toolbar-token'], 'test-host-token');
  run.resolve(response({ text: '<script>完整结果</script>', model: {} })); await pending;
  assert.equal(ui.elements.get('manual-status').dataset.state, 'done'); assert.equal(ui.elements.get('manual-result').textContent, '<script>完整结果</script>'); assert.equal(ui.elements.get('manual-result').hidden, false); assert.equal(ui.elements.get('manual-run').disabled, false); assert.equal(ui.timers.size, 0);
  assert.equal(ui.logs.join(' ').includes('私密测试文字'), false); assert.equal(ui.logs.join(' ').includes('完整结果'), false);
});

test('取消等待会中止请求且迟到结果不会覆盖取消状态', async () => {
  const run = deferred(); const ui = await loadSettings({ onRun: () => run.promise }); ui.elements.get('manual-text').value = '待取消';
  const pending = ui.elements.get('manual-run').fire('click'); await flush(); await ui.elements.get('manual-cancel').fire('click');
  assert.equal(ui.calls.find((call) => call.path === '/run').signal.aborted, true); assert.equal(ui.elements.get('manual-status').dataset.state, 'cancelled');
  run.resolve(response({ text: '迟到结果' })); await pending;
  assert.equal(ui.elements.get('manual-status').dataset.state, 'cancelled'); assert.equal(ui.elements.get('manual-result').hidden, true); assert.equal(ui.elements.get('manual-run').disabled, false); assert.equal(ui.logs.some((line) => line.includes('测试失败')), false);
});

test('模型错误和客户端超时均给出明确反馈并恢复按钮', async () => {
  const failed = await loadSettings({ onRun: () => response({ error: '模型响应超时' }, 504) }); failed.elements.get('manual-text').value = '错误测试'; await failed.elements.get('manual-run').fire('click');
  assert.equal(failed.elements.get('manual-status').dataset.state, 'error'); assert.match(failed.elements.get('manual-status').textContent, /模型响应超时/); assert.equal(failed.elements.get('manual-run').disabled, false);
  const timed = await loadSettings({ onRun: (call) => new Promise((_, reject) => call.signal.addEventListener('abort', () => reject(new Error('已中止')))) }); timed.elements.get('manual-text').value = '超时测试'; const pending = timed.elements.get('manual-run').fire('click'); await flush();
  [...timed.timers.values()][0](); await pending;
  assert.equal(timed.elements.get('manual-status').dataset.state, 'error'); assert.match(timed.elements.get('manual-status').textContent, /等待模型超时/); assert.equal(timed.elements.get('manual-run').disabled, false); assert.equal(timed.timers.size, 0);
});

test('空文字不调用模型，关闭插件后禁用手动测试', async () => {
  const ui = await loadSettings(); await ui.elements.get('manual-run').fire('click'); assert.match(ui.elements.get('manual-status').textContent, /先粘贴/); assert.equal(ui.calls.some((call) => call.path === '/run'), false);
  ui.elements.get('enabled').checked = false; await ui.elements.get('enabled').fire('input'); assert.equal(ui.elements.get('manual-run').disabled, true);
});

test('本次修改文件均为UTF8无BOM及LF，无零宽、替换字符和不可见控制字符', async () => {
  for (const path of ['../web/settings.html', '../web/settings.js', '../web/styles.css', './web.test.mjs']) {
    const bytes = await readFile(new URL(path, import.meta.url));
    assert.notEqual(bytes.subarray(0, 3).toString('hex'), 'efbbbf', path + ' 包含BOM');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    assert.equal(/[\r\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060\ufeff\ufffd]/u.test(text), false, path + ' 包含异常字符或CRLF');
  }
  new vm.Script(script, { filename: 'web/settings.js' });
  const css = await readFile(new URL('../web/styles.css', import.meta.url), 'utf8');
  assert.equal([...css.matchAll(/\{/g)].length, [...css.matchAll(/\}/g)].length, '样式花括号未闭合');
  assert.equal(/<script\b(?![^>]*\bsrc=)[^>]*>/i.test(html), false, '不得增加内联脚本');
});
