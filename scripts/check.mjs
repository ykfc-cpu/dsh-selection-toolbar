import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const files = ['package.json', 'cordis.patch.yml', 'src/config.mjs', 'src/host.mjs', 'client/client.js', 'web/settings.html', 'web/settings.js', 'web/styles.css', 'assets/bubble.html', 'assets/icon.svg', 'scripts/build.mjs', 'scripts/check.mjs', 'test/config.test.mjs', 'test/web.test.mjs', 'test/host.test.mjs', 'test/client-settings.test.mjs', 'test/bubble.test.mjs', 'README.md', 'CHANGELOG.md', '.gitignore', 'native/Cargo.toml', 'native/Cargo.lock', 'native/.cargo/config.toml', 'native/README.md', 'native/bin/说明.txt', 'native/src/main.rs', 'native/src/webview.rs', 'native/bubble-smoke.mjs'];
let failed = false;
for (const name of files) {
  try {
    const bytes = await readFile(join(root, name));
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const problems = [];
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) problems.push('含 BOM');
    if (text.includes('\r')) problems.push('含 CRLF 或孤立回车');
    if (/[\u200b-\u200d\u2060\ufeff]/u.test(text)) problems.push('含零宽字符');
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text)) problems.push('含不可见控制字符');
    if (text.includes('\ufffd')) problems.push('含替换字符，可能存在乱码');
    if (problems.length) throw new Error(problems.join('、'));
    if (/\.(?:mjs|js)$/.test(name)) {
      const result = spawnSync(process.execPath, ['--check', join(root, name)], { stdio: 'inherit', shell: false, windowsHide: true });
      if (result.error || result.status !== 0) throw result.error || new Error('JavaScript 语法检查失败');
    }
  } catch (error) { failed = true; console.error('[检查] ' + name + '：' + error.message); }
}
if (failed) process.exitCode = 1;
else console.info('[检查] ' + files.length + ' 个源码文件编码、控制字符和 JavaScript 语法检查通过');
