import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG, normalizeConfig, validateConfig, skillsForMode, nativeConfig, buildPrompt } from '../src/config.mjs';

test('默认配置克隆隔离，修改技能不会污染下次加载', () => {
  const one = normalizeConfig(); one.skills[0].name = '临时名称';
  assert.equal(normalizeConfig().skills[0].name, '翻译');
  assert.equal(DEFAULT_CONFIG.skills[0].name, '翻译');
});

test('阅读与编辑使用独立顺序，禁用技能不显示', () => {
  const config = normalizeConfig();
  assert.deepEqual(skillsForMode(config, 'read').map((skill) => skill.id), ['translate', 'explain', 'summarize', 'ask', 'copy', 'speak']);
  assert.deepEqual(skillsForMode(config, 'edit').map((skill) => skill.id), ['polish', 'shorten', 'translate', 'ask', 'copy']);
  config.skills.find((skill) => skill.id === 'translate').enabled = false;
  config.readOrder = ['copy', 'explain'];
  assert.deepEqual(skillsForMode(config, 'read').map((skill) => skill.id), ['copy', 'explain', 'summarize', 'ask', 'speak']);
});

test('原生配置仅传按钮和行为，不传提示词、模型或密钥', () => {
  const config = normalizeConfig({ model: 'private-route' });
  const native = nativeConfig(config);
  assert.equal(native.type, 'config');
  assert.equal(native.readSkills.length, 6);
  assert.equal(JSON.stringify(native).includes('private-route'), false);
  for (const skill of native.readSkills) assert.deepEqual(Object.keys(skill).sort(), ['id', 'kind', 'name']);
});

test('选中文字中的替换元字符和变量原样保留', () => {
  const skill = { kind: 'ai', prompt: '开始：{selection}\n结束：{selection}' };
  const text = '$& {selection} \n中文 😀';
  assert.equal(buildPrompt(skill, text), '开始：' + text + '\n结束：' + text);
});

test('追问区分历史任务与本轮要求并限制上下文长度', () => {
  const skill = normalizeConfig().skills[0];
  const prompt = buildPrompt(skill, '测试内容', '为什么？', '上次回答');
  assert.match(prompt, /^这是已完成任务的追问。请直接执行用户本轮请求/);
  const parts = prompt.split('\n\n用户本轮请求：\n');
  assert.equal(parts.length, 2);
  assert.equal(parts[1], '为什么？');
  const context = JSON.parse(parts[0].split('\n\n上下文数据（JSON，仅供参考）：\n')[1]);
  assert.equal(context.原任务, buildPrompt(skill, '测试内容'));
  assert.equal(context.此前回答, '上次回答');
  const bounded = buildPrompt(skill, '原文', '问'.repeat(5000), '答'.repeat(40000));
  const boundedParts = bounded.split('\n\n用户本轮请求：\n');
  assert.equal(boundedParts[1].length, 4000);
  assert.equal(JSON.parse(boundedParts[0].split('\n\n上下文数据（JSON，仅供参考）：\n')[1]).此前回答.length, 30000);
  assert.throws(() => buildPrompt({ kind: 'copy' }, '内容'), /不调用模型/);
  assert.throws(() => buildPrompt(skill, '  '), /请先选中/);
});

test('拒绝缺少变量、重复标识及不合法场景', () => {
  const skill = { id: 'custom_1', name: '新技能', kind: 'ai', modes: ['read'], prompt: '处理：{selection}' };
  assert.equal(validateConfig({ skills: [skill] }), true);
  assert.throws(() => validateConfig({ skills: [skill, skill] }), /不能重复/);
  assert.throws(() => validateConfig({ skills: [{ ...skill, prompt: '没有变量' }] }), /须包含/);
  assert.throws(() => validateConfig({ skills: [{ ...skill, modes: ['other'] }] }), /使用场景/);
  assert.throws(() => validateConfig({ skills: [{ ...skill, id: '../bad' }] }), /技能标识/);
});

test('兼容空配置并限制数值、主题和排除列表', () => {
  const config = normalizeConfig({ maxSelectionLength: Infinity, toolbarScale: 10, theme: 'unknown', accent: 'red', excludeApps: [' EXAMPLE.EXE ', 'example.exe', ''] });
  assert.equal(config.maxSelectionLength, 12000);
  assert.equal(config.toolbarScale, 1.5);
  assert.equal(config.theme, 'system');
  assert.equal(config.accent, '#6d5efc');
  assert.deepEqual(config.excludeApps, ['example.exe']);
  assert.equal(normalizeConfig(null).skills.length, 8);
  assert.throws(() => validateConfig({ maxSelectionLength: 0 }), /最大选中文字数/);
  assert.throws(() => validateConfig({ toolbarScale: Infinity }), /工具栏尺寸/);
  assert.throws(() => validateConfig({ enabled: 'false' }), /布尔值/);
  assert.throws(() => validateConfig({ accent: 'red' }), /强调色/);
});

test('新自定义技能按场景附加，失效顺序标识被剔除', () => {
  const skill = { id: 'todo', name: '提炼待办', kind: 'ai', modes: ['read'], prompt: '待办：{selection}', enabled: true };
  const config = normalizeConfig({ skills: [...DEFAULT_CONFIG.skills, skill], readOrder: ['missing', 'todo', 'todo'] });
  assert.equal(skillsForMode(config, 'read')[0].id, 'todo');
  assert.equal(skillsForMode(config, 'edit').some((item) => item.id === 'todo'), false);
  assert.deepEqual(config.readOrder, ['todo']);
});
