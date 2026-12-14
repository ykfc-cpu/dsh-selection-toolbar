import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { mkdtempSync, readFileSync } from 'node:fs';
import * as fileSystem from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeConfig } from '../src/config.mjs';

const testHome = mkdtempSync(join(tmpdir(), 'dsh-selection-host-test-'));
const stubSource = 
  'export function createUserMessage(value) { return {role:"user",...value}; }' +
  'export class BlockAssembler {' +
  ' constructor(){this.text="";this.finish={kind:"stop"};this.completed=null;}' +
  ' push(chunk){if(chunk.type==="text-delta")this.text+=chunk.text;' +
  ' if(chunk.type==="finish")this.finish=chunk.reason;' +
  ' if(chunk.type==="block-end"&&chunk.block.type==="text")this.completed=chunk.block.text;}' +
  ' blocks(){return [{type:"text",text:this.completed??this.text}];}}';
const dataUrl = (value) => 'data:text/javascript;base64,' + Buffer.from(value).toString('base64');
globalThis.__dshSelectionTestFs = fileSystem;
let lastNativeChild;
globalThis.__dshSelectionTestSpawn = () => {
  const child = new EventEmitter();
  child.exitCode = null; child.killed = false;
  child.stdin = new EventEmitter();
  child.messages = [];
  child.stdin.writable = true;
  child.stdin.write = (line) => {
    const message = JSON.parse(line);
    child.messages.push(message);
    child.emit('sent', message);
    return true;
  };
  child.stdin.end = () => {};
  child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
  child.kill = () => { child.killed = true; child.exitCode = 0; child.emit('exit', 0); };
  child.unref = () => {};
  lastNativeChild = child;
  return child;
};
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'node:fs') return { url: dataUrl('const fs = globalThis.__dshSelectionTestFs; export const {appendFileSync,mkdirSync,readFileSync,renameSync,statSync,unlinkSync,writeFileSync} = fs; export const existsSync = (path) => String(path).endsWith("dsh-selection-toolbar.exe") || fs.existsSync(path);'), shortCircuit: true };
    if (specifier === 'node:child_process') return { url: dataUrl('export const spawn = (...args) => globalThis.__dshSelectionTestSpawn(...args);'), shortCircuit: true };
    if (specifier === '@deepseek-ai/dsh-home-paths') return { url: dataUrl('export const resolveDshHome = () => ' + JSON.stringify(testHome) + ';'), shortCircuit: true };
    if (specifier === '@deepseek-ai/dsh-llm') return { url: dataUrl(stubSource), shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
const { apply, generateText } = await import('../src/host.mjs');
const config = () => normalizeConfig();
const input = () => ({ skillId: 'translate', text: 'sample text', mode: 'read' });
const selected = { provider: 'configured-provider', model: 'configured-model', reasoningEffort: 'low' };
const owner = { principal: { kind: 'owner' } };
const modelContext = (stream) => ({ agentDefaultModel: { currentSelection: () => selected }, llm: { stream } });

function response() {
  const res = new EventEmitter();
  Object.assign(res, {
    headersSent: false, destroyed: false, writableEnded: false,
    writeHead(status, headers) { this.statusCode = status; this.headers = headers; this.headersSent = true; },
    end(body) { this.body = body; this.writableEnded = true; },
  });
  return res;
}
function request(method, url, body, extraHeaders = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  req.method = method; req.url = url;
  req.headers = { host: '127.0.0.1:8080', origin: 'http://127.0.0.1:8080', 'x-selection-toolbar-client': '1', ...extraHeaders };
  req.socket = {};
  return req;
}
function host(ctx = {}) {
  const effects = [];
  const routes = new Map();
  const runtime = apply({
    ...ctx,
    effect(callback) { effects.push(callback); },
    webServer: {
      register(route) { routes.set(route.path, route); return () => routes.delete(route.path); },
      getOrigin: () => 'http://127.0.0.1:8080',
    },
  });
  return { runtime, effects, routes };
}

async function nativeHost(ctx) {
  const logs = [];
  const { runtime } = host({ ...ctx, logger: { info: (message) => logs.push(message), warn: (message) => logs.push(message) } });
  const res = response();
  await runtime.handleApi(request('PUT', '/api/selection-toolbar/config', { ...config(), enabled: true }), res, owner);
  assert.equal(res.statusCode, 200);
  return { runtime, logs, child: lastNativeChild };
}

function waitForResult(child) {
  return new Promise((resolve) => {
    const onMessage = (message) => {
      if (message.type !== 'result' || !message.done) return;
      child.off('sent', onMessage);
      resolve(message);
    };
    child.on('sent', onMessage);
  });
}

test('宿主导出可加载的 apply 函数', () => {
  assert.equal(typeof apply, 'function');
});

test('空默认模型返回可见错误且不发起模型请求', async () => {
  let called = false;
  const ctx = { llm: { stream() { called = true; } } };
  await assert.rejects(generateText(ctx, config(), input()), /尚未在 DSH 中配置默认模型/);
  assert.equal(called, false);
});

test('原生朗读与复制技能不能误入模型请求', async () => {
  let called = false;
  const ctx = modelContext(() => { called = true; });
  for (const skillId of ['copy', 'speak']) {
    await assert.rejects(generateText(ctx, config(), { ...input(), skillId }), /原生程序处理/);
  }
  assert.equal(called, false);
});

test('使用已配置默认模型，流式正文不包含推理文本', async () => {
  let options;
  const parts = [];
  const ctx = modelContext(async function* (value) {
    options = value;
    yield { type: 'reasoning-delta', index: 0, text: 'private reasoning' };
    yield { type: 'text-delta', index: 1, text: 'hello ' };
    yield { type: 'text-delta', index: 1, text: 'world' };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  const result = await generateText(ctx, config(), input(), undefined, (part) => parts.push(part));
  assert.equal(result.text, 'hello world');
  assert.equal(options.provider, selected.provider);
  assert.equal(options.model, selected.model);
  assert.equal(options.reasoningEffort, selected.reasoningEffort);
  assert.equal(options.sessionId, 'dsh-selection-toolbar');
  assert.deepEqual(parts.map((part) => part.text), ['hello ', 'world']);
  assert.equal('apiKey' in options, false);
});

test('模型部分输出后错误或截断不能误报成功', async () => {
  for (const kind of ['error', 'aborted', 'max-tokens']) {
    const ctx = modelContext(async function* () {
      yield { type: 'text-delta', index: 0, text: 'partial' };
      yield { type: 'finish', reason: { kind, failure: { code: 'TEST_FAILURE', message: 'secret must never surface' } } };
    });
    await assert.rejects(generateText(ctx, config(), input()), (error) => {
      assert.equal(error.message.includes('secret'), false);
      assert.equal(error.status, kind === 'aborted' ? 499 : 502);
      return true;
    });
  }
});

test('取消信号传入模型流并中止结果', async () => {
  const controller = new AbortController();
  let receivedSignal;
  const ctx = modelContext(async function* (options) {
    receivedSignal = options.signal;
    controller.abort();
    throw new Error('cancelled');
  });
  await assert.rejects(generateText(ctx, config(), input(), controller.signal), (error) => error.status === 499 && error.message === '生成已取消');
  assert.equal(receivedSignal.aborted, true);
});

test('管理路由只允许已认证的所有者读取状态和执行操作', async (t) => {
  const { effects, routes } = host();
  t.after(effects[0]());
  const api = routes.get('/api/selection-toolbar');
  const state = response();
  await api.handler(request('GET', api.path + '/state'), state, owner);
  assert.equal(state.statusCode, 200);
  for (const peer of [undefined, {}, { principal: { kind: 'guest' } }]) {
    for (const [method, route] of [['GET', 'state'], ['PUT', 'config'], ['POST', 'action'], ['POST', 'run']]) {
      const denied = response();
      await api.handler(request(method, api.path + '/' + route), denied, peer);
      assert.equal(denied.statusCode, 403);
      assert.deepEqual(Object.keys(JSON.parse(denied.body)), ['error']);
    }
  }
  assert.equal(api.auth, 'required');
});

test('跨站请求被拒绝', async () => {
  const { runtime } = host();
  const res = response();
  await runtime.handleApi(request('GET', '/api/selection-toolbar/state', undefined, { origin: 'https://other.invalid', 'sec-fetch-site': 'cross-site' }), res, owner);
  assert.equal(res.statusCode, 403);
});

test('同源提交可用，空来源及跨协议跨端口提交仍被拒绝', async () => {
  const { runtime } = host();
  const allowed = response();
  await runtime.handleApi(request('POST', '/api/selection-toolbar/action', { action: 'stop' }, { 'sec-fetch-site': 'same-origin' }), allowed, owner);
  assert.equal(allowed.statusCode, 200);
  for (const headers of [
    { origin: 'null', 'sec-fetch-site': 'same-origin' },
    { origin: undefined, 'sec-fetch-site': 'same-origin' },
    { origin: 'https://127.0.0.1:8080' },
    { origin: 'http://127.0.0.1:8081' },
    { 'sec-fetch-site': 'cross-site' },
    { 'x-selection-toolbar-client': undefined },
  ]) {
    const denied = response();
    await runtime.handleApi(request('POST', '/api/selection-toolbar/action', { action: 'stop' }, headers), denied, owner);
    assert.equal(denied.statusCode, 403);
  }
});

test('桌面转发移除来源头后须携带本次宿主令牌才能提交', async () => {
  const { runtime } = host();
  const state = response();
  await runtime.handleApi(request('GET', '/api/selection-toolbar/state', undefined, { origin: undefined }), state, owner);
  assert.equal(state.statusCode, 200);
  const { clientToken } = JSON.parse(state.body);
  assert.equal(typeof clientToken, 'string');
  assert.ok(clientToken.length >= 32);
  const allowed = response();
  await runtime.handleApi(request('POST', '/api/selection-toolbar/action', { action: 'stop' }, { origin: undefined, 'x-selection-toolbar-token': clientToken }), allowed, owner);
  assert.equal(allowed.statusCode, 200);
  const otherState = response();
  await host().runtime.handleApi(request('GET', '/api/selection-toolbar/state'), otherState, owner);
  for (const headers of [
    { origin: undefined },
    { origin: undefined, 'x-selection-toolbar-token': 'invalid' },
    { origin: undefined, 'x-selection-toolbar-token': JSON.parse(otherState.body).clientToken },
    { origin: undefined, 'sec-fetch-site': 'cross-site', 'x-selection-toolbar-token': clientToken },
    { origin: undefined, 'sec-fetch-site': 'same-origin', 'x-selection-toolbar-token': clientToken },
    { origin: 'null', 'x-selection-toolbar-token': clientToken },
    { origin: 'https://other.invalid', 'x-selection-toolbar-token': clientToken },
    { origin: undefined, 'x-selection-toolbar-token': clientToken, 'x-selection-toolbar-client': undefined },
  ]) {
    const denied = response();
    await runtime.handleApi(request('POST', '/api/selection-toolbar/action', { action: 'stop' }, headers), denied, owner);
    assert.equal(denied.statusCode, 403);
  }
  assert.equal('clientToken' in (await runtime.getState()).config, false);
});

test('无效配置被拒绝且不会静默清空技能', async () => {
  const { runtime } = host();
  const res = response();
  await runtime.handleApi(request('PUT', '/api/selection-toolbar/config', { skills: [{ id: 'bad' }] }), res, owner);
  assert.equal(res.statusCode, 400);
  assert.equal((await runtime.getState()).config.skills.length, config().skills.length);
});

test('合法配置持久化到隔离自身目录', async () => {
  const { runtime } = host();
  const res = response();
  const next = { ...config(), enabled: false, theme: 'dark' };
  await runtime.handleApi(request('PUT', '/api/selection-toolbar/config', next), res, owner);
  assert.equal(res.statusCode, 200);
  const saved = JSON.parse(readFileSync(join(testHome, 'dsh-selection-toolbar', 'config.json'), 'utf8'));
  assert.equal(saved.theme, 'dark');
  assert.equal(saved.enabled, false);
});

test('静态资源只接受白名单路径', async () => {
  const { runtime } = host();
  const denied = response();
  await runtime.handleWeb(request('GET', '/selection-toolbar/src/host.mjs'), denied);
  assert.equal(denied.statusCode, 404);
  const icon = response();
  await runtime.handleWeb(request('GET', '/selection-toolbar/icon.svg'), icon);
  assert.equal(icon.statusCode, 200);
  assert.equal(icon.headers['content-type'].startsWith('image/svg+xml'), true);
  const page = response();
  await runtime.handleWeb(request('GET', '/selection-toolbar/'), page);
  assert.equal(page.statusCode, 200);
  assert.equal(page.headers['referrer-policy'], 'same-origin');
  assert.match(page.headers['content-security-policy'], /connect-src 'self'/);
});

test('原生取消消息与真实终止分块不会误记模型失败', { timeout: 2000 }, async () => {
  let seenSignal;
  const ctx = modelContext(async function* (options) {
    seenSignal = options.signal;
    await new Promise((resolve) => options.signal.addEventListener('abort', resolve, { once: true }));
    yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED' } } };
  });
  const { runtime, logs, child } = await nativeHost(ctx);
  runtime.handleNativeMessage({ type: 'run', requestId: 'cancel-test', ...input() });
  runtime.handleNativeMessage({ type: 'cancel', requestId: 'cancel-test' });
  await new Promise(setImmediate);
  assert.equal(seenSignal.aborted, true);
  assert.equal(logs.some((message) => message.includes('来源 原生取消消息') && message.includes('耗时 ')), true);
  assert.equal(logs.some((message) => message.includes('模型请求失败')), false);
  assert.equal(child.messages.some((message) => message.type === 'result' && message.done), false);
});

test('指定其它模型时不继承默认模型的推理档位', async () => {
  let options;
  const ctx = modelContext(async function* (value) {
    options = value;
    yield { type: 'text-delta', index: 0, text: 'ok' };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  await generateText(ctx, { ...config(), model: JSON.stringify(['other-provider', 'other-model']) }, input());
  assert.equal(options.provider, 'other-provider');
  assert.equal(options.model, 'other-model');
  assert.equal('reasoningEffort' in options, false);
});

test('推理阶段只报告状态且正文开始后不倒退', async () => {
  const phases = [];
  const parts = [];
  const ctx = modelContext(async function* () {
    yield { type: 'reasoning-delta', index: 0, text: 'private reasoning' };
    yield { type: 'reasoning-delta', index: 0, text: 'private continuation' };
    yield { type: 'text-delta', index: 1, text: 'hello' };
    yield { type: 'reasoning-delta', index: 2, text: 'private trailing reasoning' };
    yield { type: 'text-delta', index: 1, text: ' world' };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  const result = await generateText(ctx, config(), input(), undefined, (part) => parts.push(part), (progress) => phases.push(progress));
  assert.equal(result.text, 'hello world');
  assert.deepEqual(phases.map((progress) => progress.phase), ['connecting', 'thinking', 'generating']);
  assert.equal(phases.every((progress) => typeof progress.status === 'string' && !('text' in progress)), true);
  assert.equal(JSON.stringify({ phases, parts }).includes('private'), false);
});

test('真实超时终止分块与适配器超时异常返回504', async () => {
  for (const kind of ['aborted', 'error', 'throw']) {
    const ctx = modelContext(async function* () {
      if (kind === 'throw') throw Object.assign(new Error('private upstream detail'), { code: 'TIMEOUT' });
      yield { type: 'finish', reason: { kind, failure: { code: 'TIMEOUT', message: 'private upstream detail' } } };
    });
    await assert.rejects(generateText(ctx, config(), input()), (error) => error.status === 504 && error.message.includes('超时') && !error.message.includes('private'));
  }
});

test('总请求预算保持120秒且超时信号不误报用户取消', async () => {
  const original = AbortSignal.timeout;
  const controller = new AbortController();
  let duration;
  AbortSignal.timeout = (milliseconds) => { duration = milliseconds; return controller.signal; };
  try {
    const ctx = modelContext(async function* () {
      controller.abort(new DOMException('private timeout detail', 'TimeoutError'));
      yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED' } } };
    });
    await assert.rejects(generateText(ctx, config(), input()), (error) => error.status === 504 && error.message.includes('超时'));
    assert.equal(duration, 120000);
  } finally {
    AbortSignal.timeout = original;
  }
});

test('原生进度独立于正文且日志不写请求与推理内容', { timeout: 2000 }, async () => {
  const ctx = modelContext(async function* () {
    yield { type: 'reasoning-delta', index: 0, text: 'private reasoning' };
    yield { type: 'text-delta', index: 1, text: 'translated result' };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  const { runtime, logs, child } = await nativeHost(ctx);
  const done = waitForResult(child);
  runtime.handleNativeMessage({ type: 'run', requestId: 'progress-test', ...input() });
  await done;
  assert.deepEqual(child.messages.filter((message) => message.type === 'progress').map((message) => message.phase), ['connecting', 'thinking', 'generating']);
  assert.equal(child.messages.filter((message) => message.type === 'result').map((message) => message.text).join(''), 'translated result');
  assert.equal(JSON.stringify(child.messages).includes('private reasoning'), false);
  assert.equal(logs.some((message) => message.includes('模型首个分块') && message.includes('阶段 思考')), true);
  assert.equal(logs.some((message) => message.includes('模型首个正文分块')), true);
  assert.equal(logs.some((message) => message.includes('模型请求已完成') && message.includes('耗时 ')), true);
  assert.equal(logs.some((message) => /sample text|private reasoning|translated result/.test(message)), false);
});

test('原生结果发送失败不会记录成功且状态显示断开', { timeout: 2000 }, async () => {
  const ctx = modelContext(async function* () {
    yield { type: 'text-delta', index: 0, text: 'result' };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  const { runtime, logs, child } = await nativeHost(ctx);
  const original = child.stdin.write;
  child.stdin.write = (line) => {
    if (JSON.parse(line).type === 'result') throw new Error('private pipe detail');
    return original(line);
  };
  runtime.handleNativeMessage({ type: 'run', requestId: 'delivery-test', ...input() });
  await new Promise(setImmediate);
  assert.equal(logs.some((message) => message.includes('结果发送失败')), true);
  assert.equal(logs.some((message) => message.includes('模型请求已完成')), false);
  assert.equal((await runtime.getState()).status.error.includes('连接已断开'), true);
  assert.equal(logs.some((message) => message.includes('private')), false);
});

test('原生输入流背压不会被当成发送失败', { timeout: 2000 }, async () => {
  const ctx = modelContext(async function* () {
    yield { type: 'text-delta', index: 0, text: 'result' };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  const { runtime, logs, child } = await nativeHost(ctx);
  const original = child.stdin.write;
  child.stdin.write = (line) => { original(line); return false; };
  const done = waitForResult(child);
  runtime.handleNativeMessage({ type: 'run', requestId: 'backpressure-test', ...input() });
  const message = await done;
  assert.equal('error' in message, false);
  assert.equal(logs.some((entry) => entry.includes('模型请求已完成')), true);
  assert.equal(logs.some((entry) => entry.includes('结果发送失败')), false);
});

test('原生输入流异步错误中止在途请求且不会重复记录', { timeout: 2000 }, async () => {
  let seenSignal;
  const ctx = modelContext(async function* (options) {
    seenSignal = options.signal;
    await new Promise((resolve) => options.signal.addEventListener('abort', resolve, { once: true }));
    yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED' } } };
  });
  const { runtime, logs, child } = await nativeHost(ctx);
  runtime.handleNativeMessage({ type: 'run', requestId: 'pipe-test', ...input() });
  child.stdin.emit('error', new Error('private pipe detail'));
  child.stdin.emit('error', new Error('private repeated pipe detail'));
  await new Promise(setImmediate);
  assert.equal(seenSignal.aborted, true);
  assert.equal((await runtime.getState()).status.error.includes('连接已断开'), true);
  assert.equal(logs.filter((message) => message.includes('原生结果通道已断开')).length, 1);
  assert.equal(logs.some((message) => message.includes('来源 原生通道断开')), true);
  assert.equal(logs.some((message) => /模型请求失败|private/.test(message)), false);
});

test('设置页预览仍返回完整JSON结果并透传默认推理档位', async () => {
  let options;
  const ctx = modelContext(async function* (value) {
    options = value;
    yield { type: 'text-delta', index: 0, text: 'preview result' };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  const { runtime } = host(ctx);
  const res = response();
  await runtime.handleApi(request('POST', '/api/selection-toolbar/run', input()), res, owner);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), { text: 'preview result', model: selected });
  assert.equal(options.reasoningEffort, selected.reasoningEffort);
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
});
