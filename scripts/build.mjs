import { spawnSync } from 'node:child_process';
import { copyFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const native = join(root, 'native');
if (process.platform !== 'win32') throw new Error('Windows 原生程序需要在 Windows 上构建');
console.info('[dsh-selection-toolbar] 开始构建 Rust 原生核心');
const environment = { ...process.env };
const sysroot = spawnSync('rustc', ['--print', 'sysroot'], { cwd: native, encoding: 'utf8', windowsHide: true });
if (sysroot.error || sysroot.status !== 0) throw sysroot.error || new Error('无法读取 Rust 工具链位置');
const version = spawnSync('rustc', ['--version', '--verbose'], { cwd: native, encoding: 'utf8', windowsHide: true });
if (version.error || version.status !== 0) throw version.error || new Error('无法读取 Rust 目标平台');
if (version.stdout.includes('host: x86_64-pc-windows-gnu')) {
  environment.CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER ||= join(sysroot.stdout.trim(), 'lib', 'rustlib', 'x86_64-pc-windows-gnu', 'bin', 'rust-lld.exe');
}
const result = spawnSync('cargo', ['build', '--release', '--locked', '--manifest-path', join(native, 'Cargo.toml')], { cwd: native, env: environment, stdio: 'inherit', shell: false, windowsHide: true });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status || 1);
await mkdir(join(native, 'bin'), { recursive: true });
await copyFile(join(native, 'target', 'release', 'dsh-selection-toolbar.exe'), join(native, 'bin', 'dsh-selection-toolbar.exe'));
console.info('[dsh-selection-toolbar] 原生程序已写入 native/bin，可打包安装');
