import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { DEFAULT_CONFIG } from '../src/config.mjs';

const source = await readFile(new URL('../client/client.js', import.meta.url), 'utf8');
const clone = (value) => JSON.parse(JSON.stringify(value));
const flush = () => new Promise((resolve) => setImmediate(resolve));
const response = (value, ok = true) => ({ ok, status: ok ? 200 : 500, async json() { return value; } });

async function mount({ onRun, onSave, nativeStatus = { running: true } } = {}) {
  let definition; let component; let cursor = 0; let first = true; let tree; let server = clone(DEFAULT_CONFIG);
  let hooks = []; let effects = []; let cleanup = []; const calls = []; const timers = new Map();
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter((value) => value !== null && value !== false && value !== undefined) }),
    useState(initial) { const index = cursor++; if (first) hooks[index] = typeof initial === 'function' ? initial() : initial; return [hooks[index], (value) => { hooks[index] = typeof value === 'function' ? value(hooks[index]) : value; }]; },
    useRef(initial) { const index = cursor++; if (first) hooks[index] = { current: initial }; return hooks[index]; },
    useEffect(effect) { cursor++; if (first) effects.push(effect); },
  };
  const sandbox = { URL, AbortController, Set, crypto: { randomUUID: () => '12345678-1234-1234-1234-123456789abc' }, console: { info() {}, warn() {} }, document: { baseURI: 'http://localhost:8080/' },
    window: { __ModuleLoader__: { load(value) { definition = value; } }, addEventListener() {}, removeEventListener() {}, setTimeout(callback) { const id = timers.size + 1; timers.set(id, callback); return id; }, clearTimeout(id) { timers.delete(id); } },
    async fetch(url, options) {
      const route = new URL(url).pathname.split('/').at(-1); const body = options.body ? JSON.parse(options.body) : undefined;
      calls.push({ route, method: options.method, body, signal: options.signal });
      if (route === 'state') return response({ config: clone(server), status: clone(nativeStatus), models: [] });
      if (route === 'config') { if (onSave) return onSave(body); server = clone(body); return response({ config: clone(server) }); }
      if (route === 'run') return onRun ? onRun(body, options.signal) : response({ text: '测试译文' });
      return response({ accepted: true });
    },
  };
  vm.runInNewContext(source, sandbox, { filename: 'client/client.js' });
  const plugin = definition.factory((name) => { assert.equal(name, 'react'); return React; });
  plugin.apply({ slots: { inject(name, generator) { for (const item of generator()) void item; }, register(info, view) { component = view; return () => {}; } } });
  const render = () => { cursor = 0; tree = component(); if (first) { first = false; cleanup = effects.map((effect) => effect()); } return tree; };
  const nodes = (node = tree) => node && typeof node === 'object' ? [node, ...node.children.flatMap((child) => nodes(child))] : [];
  const textOf = (node) => typeof node === 'object' ? node.children.map(textOf).join('') : String(node);
  const find = (predicate) => { render(); const found = nodes().find(predicate); assert.ok(found, '找不到所需控件'); return found; };
  const byLabel = (label) => find((node) => node.props['aria-label'] === label);
  const button = (label) => find((node) => node.type === 'button' && textOf(node) === label);
  const unmount = () => { for (const dispose of cleanup) dispose?.(); };
  render(); await flush(); render();
  return { render, nodes, textOf, byLabel, button, calls, timers, unmount,
    async remount() { unmount(); hooks = []; effects = []; cleanup = []; first = true; render(); await flush(); render(); },
    setServer(value) { server = clone(value); }, getServer: () => clone(server),
  };
}

test('原生设置刷新和重开保留草稿，保存后清除未保存状态', async () => {
  const ui = await mount();
  assert.equal(ui.nodes().some((node) => ['iframe', 'dialog'].includes(node.type)), false);
  ui.byLabel('最大选中文字数').props.onChange({ target: { value: '18000' } });
  await ui.button('刷新状态').props.onClick();
  assert.equal(ui.byLabel('最大选中文字数').props.value, 18000);
  await ui.remount();
  assert.equal(ui.byLabel('最大选中文字数').props.value, 18000);
  assert.equal(ui.button('保存设置').props.disabled, false);
  await ui.button('保存设置').props.onClick();
  assert.equal(ui.getServer().maxSelectionLength, 18000);
  assert.equal(ui.button('保存设置').props.disabled, true);
  ui.unmount();
});

test('原生设置保存失败与外部配置变化均保留本地草稿', async () => {
  const ui = await mount({ onSave: () => response({ error: '保存失败' }, false) });
  ui.byLabel('最大选中文字数').props.onChange({ target: { value: '16000' } });
  await ui.button('保存设置').props.onClick();
  assert.equal(ui.byLabel('最大选中文字数').props.value, 16000);
  assert.equal(ui.button('保存设置').props.disabled, false);
  const changed = ui.getServer(); changed.maxSelectionLength = 17000; ui.setServer(changed);
  const count = ui.calls.filter((call) => call.route === 'config').length;
  await ui.button('保存设置').props.onClick();
  assert.equal(ui.calls.filter((call) => call.route === 'config').length, count);
  assert.match(ui.textOf(ui.render()), /设置已在其他页面更新/);
  ui.unmount();
});

test('保存时合并不同字段的外部修改，保留本地草稿字段', async () => {
  const ui = await mount();
  ui.byLabel('最大选中文字数').props.onChange({ target: { value: '18000' } });
  const changed = ui.getServer(); changed.accent = '#112233'; ui.setServer(changed);
  await ui.button('保存设置').props.onClick();
  assert.equal(ui.getServer().maxSelectionLength, 18000);
  assert.equal(ui.getServer().accent, '#112233');
  assert.equal(ui.button('保存设置').props.disabled, true);
  ui.unmount();
});

test('冲突选择只更新草稿，再次外部修改会重新阻止保存', async () => {
  const ui = await mount();
  ui.byLabel('最大选中文字数').props.onChange({ target: { value: '16000' } });
  ui.byLabel('工具栏主题').props.onChange({ target: { value: 'light' } });
  const changed = ui.getServer(); changed.maxSelectionLength = 15000; changed.accent = '#112233'; ui.setServer(changed);
  await ui.button('保存设置').props.onClick();
  assert.equal(ui.calls.some((call) => call.route === 'config'), false);
  ui.button('保留本地冲突项，合并其他最新设置').props.onClick();
  assert.equal(ui.calls.some((call) => call.route === 'config'), false);
  assert.equal(ui.byLabel('最大选中文字数').props.value, 16000);
  changed.maxSelectionLength = 14000; ui.setServer(changed);
  await ui.button('保存设置').props.onClick();
  assert.equal(ui.calls.some((call) => call.route === 'config'), false);
  ui.button('采用已保存冲突项，保留其他本地修改').props.onClick();
  await ui.button('保存设置').props.onClick();
  assert.equal(ui.getServer().maxSelectionLength, 14000);
  assert.equal(ui.getServer().theme, 'light');
  assert.equal(ui.getServer().accent, '#112233');
  ui.unmount();
});

test('技能和按钮顺序作为一组选择，不混合冲突的两个版本', async () => {
  for (const keepLocal of [true, false]) {
    const ui = await mount();
    ui.button('技能管理').props.onClick();
    ui.byLabel('启用翻译').props.onClick();
    const changed = ui.getServer(); changed.readOrder.reverse(); changed.accent = '#112233'; ui.setServer(changed);
    await ui.button('保存设置').props.onClick();
    assert.equal(ui.calls.some((call) => call.route === 'config'), false);
    assert.match(ui.textOf(ui.render()), /技能与按钮顺序/);
    ui.button(keepLocal ? '保留本地冲突项，合并其他最新设置' : '采用已保存冲突项，保留其他本地修改').props.onClick();
    await ui.button('保存设置').props.onClick();
    const saved = ui.getServer();
    assert.equal(saved.skills.find((skill) => skill.id === 'translate').enabled, !keepLocal);
    assert.deepEqual(saved.readOrder, keepLocal ? DEFAULT_CONFIG.readOrder : changed.readOrder);
    assert.equal(saved.accent, '#112233');
    ui.unmount();
  }
});

test('恢复冲突处理前草稿时一并恢复旧基线，仍检测外部修改', async () => {
  const ui = await mount();
  ui.byLabel('最大选中文字数').props.onChange({ target: { value: '16000' } });
  const changed = ui.getServer(); changed.maxSelectionLength = 15000; ui.setServer(changed);
  await ui.button('保存设置').props.onClick();
  ui.button('采用已保存冲突项，保留其他本地修改').props.onClick();
  assert.equal(ui.byLabel('最大选中文字数').props.value, 15000);
  ui.button('恢复冲突处理前的草稿').props.onClick();
  assert.equal(ui.byLabel('最大选中文字数').props.value, 16000);
  await ui.button('保存设置').props.onClick();
  assert.equal(ui.calls.some((call) => call.route === 'config'), false);
  assert.match(ui.textOf(ui.render()), /设置已在其他页面更新/);
  ui.unmount();
});

test('应用技能编辑时保留编辑期间最新的启用开关', async () => {
  const ui = await mount();
  ui.button('技能管理').props.onClick();
  ui.byLabel('编辑翻译').props.onClick();
  ui.byLabel('启用翻译').props.onClick();
  ui.byLabel('编辑技能').props.onSubmit({ preventDefault() {} });
  assert.equal(ui.byLabel('启用翻译').props['aria-checked'], false);
  await ui.button('保存设置').props.onClick();
  const saved = ui.getServer().skills.find((skill) => skill.id === 'translate');
  assert.equal(saved.enabled, false);
  assert.equal(saved.prompt, DEFAULT_CONFIG.skills[0].prompt);
  ui.unmount();
});

test('原生体验要求先保存，AI 测试仍允许使用当前草稿', async () => {
  const ui = await mount();
  ui.byLabel('最大选中文字数').props.onChange({ target: { value: '18000' } });
  assert.equal(ui.button('体验工具栏').props.disabled, true);
  ui.button('测试技能').props.onClick();
  ui.byLabel('待处理文字').props.onChange({ target: { value: 'Good morning.' } });
  assert.equal(ui.button('用这段文字唤起工具栏').props.disabled, true);
  assert.equal(ui.button('测试 AI 技能').props.disabled, false);
  await ui.button('保存设置').props.onClick();
  assert.equal(ui.button('用这段文字唤起工具栏').props.disabled, false);
  ui.unmount();
});

test('保存成功但原生程序未运行时明确报告生效失败', async () => {
  const ui = await mount({ nativeStatus: { running: false, error: '找不到原生程序' } });
  ui.byLabel('最大选中文字数').props.onChange({ target: { value: '18000' } });
  await ui.button('保存设置').props.onClick();
  assert.equal(ui.getServer().maxSelectionLength, 18000);
  assert.equal(ui.button('保存设置').props.disabled, true);
  assert.match(ui.textOf(ui.render()), /设置已保存，但原生工具栏尚未正常运行：找不到原生程序/);
  assert.doesNotMatch(ui.textOf(ui.render()), /已同步至原生工具栏/);
  ui.unmount();
});

test('手动测试使用当前草稿，取消会中止请求且不保存配置', async () => {
  let signal; let submitted;
  const ui = await mount({ onRun(body, value) { submitted = body; signal = value; return new Promise((resolve, reject) => { value.addEventListener('abort', () => reject(new Error('已中止')), { once: true }); }); } });
  ui.byLabel('最大选中文字数').props.onChange({ target: { value: '20000' } });
  ui.button('测试技能').props.onClick();
  ui.byLabel('待处理文字').props.onChange({ target: { value: 'Good morning.' } });
  const pending = ui.button('测试 AI 技能').props.onClick(); await flush();
  assert.equal(submitted.config.maxSelectionLength, 20000);
  assert.equal(ui.byLabel('测试场景').props.disabled, true);
  ui.button('取消等待').props.onClick(); await pending;
  assert.equal(signal.aborted, true);
  assert.match(ui.textOf(ui.render()), /已取消等待/);
  assert.equal(ui.calls.some((call) => call.route === 'config'), false);
  assert.equal(ui.timers.size, 0);
  ui.unmount();
});

test('离开设置会中止测试，重新打开时不会残留等待状态', async () => {
  let signal;
  const ui = await mount({ onRun(body, value) { signal = value; return new Promise((resolve, reject) => { value.addEventListener('abort', () => reject(new Error('已中止')), { once: true }); }); } });
  ui.button('测试技能').props.onClick();
  ui.byLabel('待处理文字').props.onChange({ target: { value: 'Test input' } });
  const pending = ui.button('测试 AI 技能').props.onClick(); await flush(); ui.unmount(); await pending;
  assert.equal(signal.aborted, true); assert.equal(ui.timers.size, 0);
});
