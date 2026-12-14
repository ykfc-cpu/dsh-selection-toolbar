import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const executable = process.argv[2] || fileURLToPath(new URL('./bin/dsh-selection-toolbar.exe', import.meta.url));
const child = spawn(executable, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
const exit = once(child, 'exit');
const requests = [];
let buffer = '';
let diagnostics = '';
let failure;
let stopTimer;
const send = (value) => {
  if (child.stdin.writable) child.stdin.write(JSON.stringify(value) + '\n');
};
const stop = () => {
  send({ type: 'shutdown' });
  child.stdin.end();
  stopTimer = setTimeout(() => { if (child.exitCode === null) child.kill(); }, 2000);
};
const deadline = setTimeout(() => {
  failure = new Error('气泡验收超时，请在工具栏点击翻译，再点击两次重新生成');
  stop();
}, 180000);
child.stderr.setEncoding('utf8').on('data', (chunk) => { diagnostics += chunk; });
child.stdin.on('error', (error) => { failure ||= error; });
child.stdout.setEncoding('utf8').on('data', (chunk) => {
  buffer += chunk;
  for (;;) {
    const end = buffer.indexOf('\n');
    if (end < 0) break;
    const line = buffer.slice(0, end).trim();
    buffer = buffer.slice(end + 1);
    if (!line) continue;
    try {
      const record = JSON.parse(line);
      if (record.type === 'ready') {
        send({ type: 'config', enabled: true, theme: 'dark', readSkills: [{ id: 'translate', name: '翻译', kind: 'ai' }], editSkills: [] });
        send({ type: 'show', text: '气泡受控验收，不调用真实模型。', mode: 'read' });
        console.info('已显示真实工具栏：点击翻译，核对具体错误；再点击重新生成，核对列表标签按文本显示；再次重新生成后自动退出。');
      }
      if (record.type !== 'run') continue;
      requests.push(record);
      const first = requests[0];
      assert.equal(record.skillId, first.skillId);
      assert.equal(record.text, first.text);
      assert.equal(record.mode, first.mode);
      assert.equal(record.question || '', first.question || '');
      assert.equal(record.previous || '', first.previous || '');
      assert.equal(new Set(requests.map((request) => request.requestId)).size, requests.length);
      if (requests.length === 1) {
        send({ type: 'result', requestId: record.requestId, text: '', done: true, error: '受控验收：模型连接失败，请检查模型配置。' });
        console.info('已发送无正文失败，等待核对真实气泡错误区域。');
      } else if (requests.length === 2) {
        send({ type: 'result', requestId: record.requestId, text: '- <b>标签应按文本显示</b>\n- **粗体应保留**\n- 尖括号 < 与 >、符号 & 应正常显示。', done: true });
        console.info('已发送安全列表夹具，等待核对错误已清除、标签未被当作网页标记。');
      } else if (requests.length === 3) {
        send({ type: 'result', requestId: record.requestId, text: '气泡协议验收完成。', done: true });
        stopTimer = setTimeout(stop, 1000);
      } else {
        throw new Error('收到多余请求');
      }
    } catch (error) {
      failure ||= error;
      stop();
    }
  }
});
try {
  const [code] = await exit;
  if (failure) throw failure;
  assert.equal(code, 0);
  assert.equal(requests.length, 3);
  assert.equal(buffer.trim(), '');
  assert.match(diagnostics, /已停止监听并退出/);
  console.log(JSON.stringify({ ok: true, realModelCalls: 0, requests: requests.length, checks: ['native-error-fixture', 'retry-new-request-id', 'retry-original-context', 'native-list-fixture', 'clean-shutdown'], visualVerification: '需结合真实气泡截图确认' }));
} finally {
  clearTimeout(deadline);
  clearTimeout(stopTimer);
  if (child.exitCode === null) child.kill();
}
