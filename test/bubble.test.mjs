import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const html = await readFile(new URL('../assets/bubble.html', import.meta.url), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
assert.ok(script, '气泡页面缺少内嵌脚本');

function loadBubble() {
  const messages = [];
  const elements = new Map();
  for (const id of ['title', 'summary', 'langs', 'answer', 'error', 'status', 'question', 'send', 'copy', 'speak', 'retry', 'cancel', 'scroller']) {
    elements.set(id, {
      id,
      textContent: '',
      value: '',
      hidden: false,
      disabled: false,
      scrollHeight: 0,
      scrollTop: 0,
      dataset: {},
      style: { setProperty() {} },
      listeners: new Map(),
      addEventListener(type, callback) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(callback);
      },
      click() {
        if (this.disabled) return;
        for (const callback of this.listeners.get('click') || []) callback({});
      },
    });
  }
  const document = {
    getElementById: (id) => elements.get(id),
    documentElement: { dataset: {}, style: { setProperty() {} } },
  };
  const webview = { postMessage: (message) => messages.push(message), addEventListener() {} };
  const window = { chrome: { webview } };
  vm.runInNewContext(script, { document, window }, { filename: 'assets/bubble.html' });
  return { elements, messages, bubble: window.bubble };
}

test('列表模型文本转义HTML与事件属性，同时保留安全粗体', () => {
  const { elements, bubble } = loadBubble();
  bubble.apply({ text: '- <img src=x onerror=alert(1)> & **安全粗体**' });
  const rendered = elements.get('answer').innerHTML;
  assert.equal(rendered, '<ul><li>&lt;img src=x onerror=alert(1)&gt; &amp; <strong>安全粗体</strong></li></ul>');
  assert.equal(rendered.includes('<img'), false);
  assert.equal(rendered.includes('<strong>安全粗体</strong>'), true);
});

test('普通正文与标题仅生成页面允许的粗体和标题标签', () => {
  const { elements, bubble } = loadBubble();
  bubble.apply({ text: '**安全标题**\n正文 <svg onload=alert(1)> **强调**' });
  assert.equal(elements.get('answer').innerHTML, '<h4>安全标题</h4><p class="lead">正文 &lt;svg onload=alert(1)&gt; <strong>强调</strong></p>');
});

test('错误独立显示且清空错误不覆盖已有正文', () => {
  const { elements, bubble } = loadBubble();
  bubble.apply({ text: '已生成正文' });
  bubble.apply({ error: '模型请求超时' });
  assert.equal(elements.get('answer').innerHTML, '<p class="lead">已生成正文</p>');
  assert.equal(elements.get('error').textContent, '模型请求超时');
  assert.equal(elements.get('error').hidden, false);
  bubble.apply({ error: '' });
  assert.equal(elements.get('error').textContent, '');
  assert.equal(elements.get('error').hidden, true);
  assert.equal(elements.get('answer').innerHTML, '<p class="lead">已生成正文</p>');
});

test('生成或朗读期间禁用朗读、重试和追问，取消按钮保留', () => {
  const { elements, bubble } = loadBubble();
  bubble.apply({ text: '已有正文', canRetry: true, canAsk: true });
  elements.get('question').value = '继续';
  bubble.apply({ running: true });
  assert.equal(elements.get('copy').disabled, false);
  assert.equal(elements.get('speak').disabled, true);
  assert.equal(elements.get('retry').disabled, true);
  assert.equal(elements.get('cancel').disabled, false);
  assert.equal(elements.get('send').disabled, true);
  bubble.apply({ running: false, speechRunning: true });
  assert.equal(elements.get('speak').disabled, true);
  assert.equal(elements.get('retry').disabled, true);
  assert.equal(elements.get('cancel').disabled, false);
  bubble.apply({ speechRunning: false });
  assert.equal(elements.get('speak').disabled, false);
  assert.equal(elements.get('retry').disabled, false);
  assert.equal(elements.get('cancel').disabled, true);
  assert.equal(elements.get('send').disabled, false);
});

test('翻译语言栏只说明目标由技能提示词决定', () => {
  assert.match(html, /目标语言由技能提示词决定/);
  assert.doesNotMatch(html, /id="lang-(?:from|to)"|中文（简体）|class="arrow"/);
});

test('朗读页面禁用追问并保留草稿，切回 AI 技能后恢复发送', () => {
  const { elements, messages, bubble } = loadBubble();
  bubble.apply({ text: '朗读原文', canAsk: false, canRetry: false, speechRunning: false });
  elements.get('question').value = '尚未发送的草稿';
  elements.get('send').click();
  assert.equal(elements.get('question').disabled, true);
  assert.equal(elements.get('question').placeholder, '请选择 AI 技能后追问');
  assert.equal(elements.get('send').disabled, true);
  assert.equal(elements.get('question').value, '尚未发送的草稿');
  assert.equal(messages.length, 1);
  bubble.apply({ text: 'AI 结果', canAsk: true, canRetry: true });
  assert.equal(elements.get('question').disabled, false);
  assert.equal(elements.get('question').placeholder, '继续追问…');
  assert.equal(elements.get('send').disabled, false);
});

test('页面继续通过原有消息桥发送复制、取消与追问', () => {
  const { elements, messages, bubble } = loadBubble();
  bubble.apply({ text: '结果', canRetry: true, canAsk: true, running: true });
  elements.get('copy').click();
  elements.get('cancel').click();
  bubble.apply({ running: false });
  elements.get('question').value = '再解释一句';
  elements.get('send').disabled = false;
  elements.get('send').click();
  assert.deepEqual(JSON.parse(JSON.stringify(messages)), [
    { type: 'bubble', action: 'ready' },
    { type: 'bubble', action: 'copy' },
    { type: 'bubble', action: 'cancel' },
    { type: 'bubble', action: 'ask', question: '再解释一句' },
  ]);
});
