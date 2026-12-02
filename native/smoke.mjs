import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const executable = process.argv[2] || fileURLToPath(new URL('./target/debug/dsh-selection-toolbar.exe', import.meta.url));
const child = spawn(executable, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
let buffer = '';
const records = [];
let diagnostics = '';
child.stderr.setEncoding('utf8').on('data', chunk => { diagnostics += chunk; });
child.stdout.setEncoding('utf8').on('data', chunk => {
  buffer += chunk;
  for (;;) {
    const end = buffer.indexOf('\n');
    if (end < 0) break;
    const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
    if (!line.trim()) continue;
    const record = JSON.parse(line); records.push(record);
    if (record.type === 'ready') {
      child.stdin.write(JSON.stringify({ type: 'config', enabled: true, readSkills: [{ id: 'test', name: '协议测试', kind: 'builtin' }], editSkills: [], toolbarScale: 1, theme: 'light' }) + '\n');
      child.stdin.write(JSON.stringify({ type: 'show', text: '原生协议冒烟测试', mode: 'read' }) + '\n');
      setTimeout(() => child.stdin.write(JSON.stringify({ type: 'shutdown' }) + '\n'), 500);
    }
  }
});
const timer = setTimeout(() => { child.kill(); }, 8000);
try {
  const [code] = await once(child, 'exit');
  assert.equal(code, 0);
  assert.equal(records.filter(row => row.type === 'ready').length, 1);
  assert.equal(buffer.trim(), '');
  assert.match(diagnostics, /配置已更新/);
  assert.match(diagnostics, /已停止监听并退出/);
  console.log(JSON.stringify({ ok: true, protocolRecords: records.map(row => row.type), checks: ['ready', 'config', 'manual-show', 'shutdown', 'stdout-json-only'] }));
} finally { clearTimeout(timer); if (child.exitCode === null) child.kill(); }
