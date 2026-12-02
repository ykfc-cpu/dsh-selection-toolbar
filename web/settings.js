(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const apiBase = new URL('../api/selection-toolbar/', window.location.href).pathname.replace(/\/$/, '');
  let config = null;
  let clientToken = '';
  let mode = 'read';
  let dirty = false;
  let lastStatus = {};
  let models = [];
  let nativeActionBusy = false;
  let manualRun = null;
  const titles = { overview: ['划词即用，思路不断。', '把翻译、解释和写作助手，放到你正在阅读的文字旁。'], skills: ['把常用动作，变成你的技能。', '为阅读和写作分别安排顺手的按钮，让每一次划词更高效。'], appearance: ['按你的习惯，恰好出现。', '调整主题、尺寸与触发范围，让工具栏融入工作节奏。'] };
  function notice(text, error = false) { $('notice').textContent = text; $('notice').hidden = !text; $('notice').classList.toggle('error', error); }
  function markDirty() { dirty = true; $('dirty-label').textContent = '有未保存的修改'; }
  function applyTheme() {
    if (!config) return;
    const dark = config.theme === 'dark' || (config.theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.body.classList.toggle('dark', dark);
    document.documentElement.style.setProperty('--accent', config.accent);
  }
  async function request(path, method = 'GET', body, signal) {
    const response = await fetch(apiBase + path, { method, signal, credentials: 'same-origin', referrerPolicy: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json', 'x-selection-toolbar-client': '1', ...(clientToken ? { 'x-selection-toolbar-token': clientToken } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.ok === false || result.error) throw new Error(result.message || result.error || '请求失败，状态码：' + response.status);
    return result;
  }
  function skillsFor(currentMode) {
    if (!config) return [];
    const order = currentMode === 'edit' ? config.editOrder : config.readOrder;
    return config.skills.filter((skill) => skill.enabled && skill.modes.includes(currentMode)).map((skill, index) => ({ skill, rank: order.includes(skill.id) ? order.indexOf(skill.id) : order.length + index })).sort((a, b) => a.rank - b.rank).map((item) => item.skill);
  }
  function button(label, action, className = 'button quiet') {
    const el = document.createElement('button'); el.type = 'button'; el.className = className; el.textContent = label; el.addEventListener('click', action); return el;
  }
  function showTab(tab) {
    if (!titles[tab]) return;
    for (const el of document.querySelectorAll('.tab-panel')) el.hidden = el.id !== 'tab-' + tab;
    for (const el of document.querySelectorAll('[data-tab]')) el.classList.toggle('active', el.dataset.tab === tab);
    $('page-title').textContent = titles[tab][0]; $('page-description').textContent = titles[tab][1];
  }
  function toolbarIcon(id, kind = '') {
    const paths = {
      brand: ['M12 3l2.6 6.4L21 12l-6.4 2.6L12 21l-2.6-6.4L3 12l6.4-2.6Z'],
      translate: ['M3 18l4-12 4 12M4.3 14h5.4M13 7h8M17 4v3M14 10c1 4 3 6 7 8M20 7c-.5 5-3 9-7 11'],
      explain: ['M12 6c-3-2-6-2-9-1v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1Zm0 0v14'],
      summarize: ['M4 6h16M4 12h16M4 18h10'],
      ask: ['M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-8l-6 4v-4H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z', 'M7 9h10M7 13h6'],
      copy: ['M8 8h12v13H8Z', 'M16 8V3H3v13h5'],
      speak: ['M4 9h4l5-5v16l-5-5H4Z', 'M16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14'],
      polish: ['m4 16 12-12 4 4L8 20H4Z', 'm13 7 4 4'],
      shorten: ['M3 5l6 6M4 11h5V6M21 19l-6-6M20 13h-5v5'],
      more: ['m6 9 6 6 6-6'],
      settings: ['M10 3h4l.5 2.5 2 1.2 2.4-.8 2 3.4-1.9 1.7v2l1.9 1.7-2 3.4-2.4-.8-2 1.2L14 21h-4l-.5-2.5-2-1.2-2.4.8-2-3.4L5 13v-2L3.1 9.3l2-3.4 2.4.8 2-1.2Z', 'M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0'],
    };
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [name, value] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false', class: 'toolbar-icon' })) svg.setAttribute(name, value);
    const key = paths[id] ? id : paths[kind] ? kind : 'brand';
    for (const d of paths[key]) { const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', d); svg.append(path); }
    return svg;
  }
  function previewButton(skill, action, iconOnly = false) {
    const el = button('', action, 'toolbar-item'); el.append(toolbarIcon(skill.id, skill.kind)); el.title = skill.name;
    if (iconOnly) el.setAttribute('aria-label', skill.name);
    else { const label = document.createElement('span'); label.className = 'toolbar-label'; label.textContent = skill.name; el.append(label); }
    return el;
  }
  function renderPreview() {
    const target = $('toolbar-preview'); target.replaceChildren();
    const sparkle = document.createElement('span'); sparkle.className = 'sparkle'; sparkle.append(toolbarIcon('brand')); target.append(sparkle);
    const skills = skillsFor(mode);
    for (const skill of skills.slice(0, 5)) target.append(previewButton(skill, () => notice('这是外观预览。点击“体验工具栏”可以在桌面打开真实的原生浮窗。')));
    const controls = document.createElement('div'); controls.className = 'toolbar-controls';
    controls.append(previewButton({ id: 'more', name: '更多技能' }, () => notice(skills.length > 5 ? '更多技能：' + skills.slice(5).map((skill) => skill.name).join('、') : '当前场景的启用技能已全部显示。'), true), previewButton({ id: 'settings', name: '外观与行为' }, () => showTab('appearance'), true));
    target.append(controls);
    $('preview-context').textContent = mode === 'edit' ? '在输入框或编辑器中选中文字，显示写作相关技能' : '在网页、文档或聊天记录中选中一段文字';
    for (const el of document.querySelectorAll('[data-mode]')) el.classList.toggle('selected', el.dataset.mode === mode);
  }
  function moveSkill(currentMode, id, delta) {
    const order = skillsFor(currentMode).map((skill) => skill.id);
    const i = order.indexOf(id); const j = i + delta;
    if (i < 0 || j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    config[currentMode === 'edit' ? 'editOrder' : 'readOrder'] = order;
    markDirty(); renderOrders(); renderPreview();
  }
  function renderOrders() {
    for (const currentMode of ['read', 'edit']) {
      const target = $(currentMode + '-order'); target.replaceChildren(); const skills = skillsFor(currentMode);
      for (const [index, skill] of skills.entries()) {
        const row = document.createElement('div'); row.className = 'order-row';
        const rank = document.createElement('span'); rank.textContent = String(index + 1).padStart(2, '0');
        const name = document.createElement('span'); name.textContent = skill.name;
        const up = button('↑', () => moveSkill(currentMode, skill.id, -1), 'icon-button'); up.disabled = index === 0; up.setAttribute('aria-label', '上移' + skill.name);
        const down = button('↓', () => moveSkill(currentMode, skill.id, 1), 'icon-button'); down.disabled = index === skills.length - 1; down.setAttribute('aria-label', '下移' + skill.name);
        row.append(rank, name, up, down); target.append(row);
      }
      if (!skills.length) { const hint = document.createElement('p'); hint.textContent = '此场景暂无启用的技能'; target.append(hint); }
    }
  }
  function renderSkills() {
    $('skill-list').replaceChildren();
    for (const skill of config.skills) {
      const row = document.createElement('div'); row.className = 'skill-row';
      const symbol = document.createElement('span'); symbol.className = 'skill-symbol'; symbol.textContent = skill.kind === 'copy' ? '▧' : '✧';
      const description = document.createElement('div'); description.className = 'skill-description';
      const title = document.createElement('strong'); title.textContent = skill.name;
      const prompt = document.createElement('p'); prompt.textContent = skill.kind === 'copy' ? '将选中文字复制到剪贴板，在本地执行' : skill.kind === 'speak' ? '使用 Windows 系统语音在本地朗读，不调用模型' : skill.prompt.replace(/\s+/g, ' ');
      const tags = document.createElement('div'); tags.className = 'mode-tags';
      for (const label of skill.modes) { const tag = document.createElement('span'); tag.textContent = label === 'edit' ? '编辑时' : '阅读时'; tags.append(tag); }
      description.append(title, prompt, tags);
      const toggle = document.createElement('input'); toggle.type = 'checkbox'; toggle.className = 'switch'; toggle.checked = skill.enabled; toggle.setAttribute('aria-label', '启用' + skill.name);
      toggle.addEventListener('change', () => { skill.enabled = toggle.checked; markDirty(); renderOrders(); renderPreview(); renderManualSkills(); });
      row.append(symbol, description, toggle, button('编辑', () => editSkill(skill.id))); $('skill-list').append(row);
    }
    renderOrders(); renderPreview(); renderManualSkills();
  }
  function renderManualSkills() {
    if (manualRun) return;
    const selected = $('manual-skill').value;
    const skills = skillsFor($('manual-mode').value).filter((skill) => skill.kind === 'ai');
    $('manual-skill').replaceChildren();
    for (const skill of skills) $('manual-skill').add(new Option(skill.name, skill.id));
    if (!skills.length) $('manual-skill').add(new Option('此场景暂无启用的 AI 技能', ''));
    $('manual-skill').value = skills.some((skill) => skill.id === selected) ? selected : skills[0]?.id || '';
    $('manual-skill').disabled = !config?.enabled || !skills.length;
    $('manual-run').disabled = !config?.enabled || !skills.length;
  }
  function manualFeedback(state, text) {
    $('manual-status').dataset.state = state; $('manual-status').textContent = text;
  }
  async function runManual() {
    if (manualRun || !config) return;
    const text = $('manual-text').value;
    const currentMode = $('manual-mode').value; const skillId = $('manual-skill').value;
    if (!config.enabled) { manualFeedback('error', '请先启用划词工具栏后再测试。'); return; }
    if (!text.trim()) { manualFeedback('error', '请先粘贴需要处理的文字。'); $('manual-text').focus(); return; }
    if (text.length > config.maxSelectionLength) { manualFeedback('error', '文字超过当前设置的字数上限。'); return; }
    if (!skillsFor(currentMode).some((skill) => skill.id === skillId && skill.kind === 'ai')) { manualFeedback('error', '请选择当前场景中已启用的 AI 技能。'); return; }
    const run = { controller: new AbortController(), cancelled: false, timedOut: false }; manualRun = run;
    for (const id of ['manual-run', 'manual-text', 'manual-mode', 'manual-skill']) $(id).disabled = true;
    $('manual-run').textContent = '等待中…'; $('manual-cancel').hidden = false; $('manual-cancel').disabled = false;
    $('manual-result').hidden = true; $('manual-result').textContent = ''; $('manual-result').setAttribute('aria-busy', 'true');
    manualFeedback('running', '正在等待模型完整返回，可随时取消等待；完成前不会显示部分结果。');
    console.info('[划词设置] 手动 AI 测试开始');
    const timeout = window.setTimeout(() => { run.timedOut = true; run.controller.abort(); }, 125000);
    try {
      const result = await request('/run', 'POST', { skillId, text, mode: currentMode, config }, run.controller.signal);
      if (run.controller.signal.aborted) throw new Error('请求已中止');
      if (typeof result.text !== 'string' || !result.text.trim()) throw new Error('模型未返回有效文字，请检查模型后重试。');
      $('manual-result').textContent = result.text; $('manual-result').hidden = false;
      manualFeedback('done', '已完成，以下为模型一次返回的完整结果。');
      console.info('[划词设置] 手动 AI 测试完成');
    } catch (error) {
      if (run.cancelled) manualFeedback('cancelled', '已取消等待，请求已断开；模型是否停止取决于提供方。');
      else if (run.timedOut) { manualFeedback('error', '等待模型超时，已断开请求。请检查模型连接后重试。'); console.warn('[划词设置] 手动 AI 测试等待超时'); }
      else { manualFeedback('error', '测试失败：' + error.message); console.warn('[划词设置] 手动 AI 测试失败'); }
    } finally {
      window.clearTimeout(timeout); manualRun = null;
      $('manual-text').disabled = false; $('manual-mode').disabled = false; $('manual-run').textContent = '测试 AI 技能'; $('manual-cancel').hidden = true; $('manual-result').setAttribute('aria-busy', 'false');
      renderManualSkills();
    }
  }
  function editSkill(id = '') {
    const skill = config.skills.find((item) => item.id === id);
    $('dialog-title').textContent = skill ? '编辑技能' : '添加技能'; $('skill-id').value = id;
    $('skill-name').value = skill?.name || ''; $('skill-prompt').value = skill?.prompt || '';
    $('skill-prompt').disabled = Boolean(skill && skill.kind !== 'ai'); $('skill-prompt').required = !skill || skill.kind === 'ai';
    $('skill-read').checked = skill ? skill.modes.includes('read') : true; $('skill-edit').checked = skill ? skill.modes.includes('edit') : true;
    $('delete-skill').hidden = !skill; $('skill-dialog').showModal();
  }
  function renderFields() {
    $('enabled').checked = config.enabled; $('model').value = config.model; $('max-length').value = config.maxSelectionLength;
    $('theme').value = config.theme; $('accent').value = config.accent; $('toolbar-scale').value = config.toolbarScale;
    $('scale-value').textContent = Math.round(config.toolbarScale * 100) + '%'; $('exclude-apps').value = config.excludeApps.join('\n');
    applyTheme(); renderSkills();
  }
  function renderStatus(status = {}) {
    lastStatus = status; $('status-dot').classList.toggle('online', status.running === true);
    $('status-text').textContent = status.running ? '原生工具栏运行中' : status.error ? '原生程序需要处理' : '原生工具栏未启动';
    $('native-details').textContent = status.error || (status.running ? '已连接 · Windows 原生进程运行中' : '平台：' + (status.platform || '未知') + ' · 当前未运行');
    if (!nativeActionBusy) $('start-native').textContent = status.running ? '重新启动原生工具栏' : '启动原生工具栏';
  }
  async function refresh() {
    const result = await request('/state');
    clientToken = typeof result.clientToken === 'string' ? result.clientToken : '';
    renderStatus(result.status);
    models = Array.isArray(result.models) ? result.models : [];
    const selectedModel = config?.model || result.config?.model || '';
    $('model').replaceChildren(new Option('跟随 DSH 默认模型', ''));
    for (const item of models) $('model').add(new Option(item.name, item.id));
    if (selectedModel && !models.some((item) => item.id === selectedModel)) $('model').add(new Option('已保存的模型（当前不可用）', selectedModel));
    $('model').value = selectedModel;
    if (!dirty || !config) { config = result.config; if (!config?.skills) throw new Error('宿主返回的配置不完整'); renderFields(); }
    return result;
  }
  async function action(name, extra = {}) {
    if (nativeActionBusy) return;
    nativeActionBusy = true;
    for (const id of ['start-native', 'stop-native', 'demo', 'manual-show']) $(id).disabled = true;
    if (name === 'restart') $('start-native').textContent = '正在重新启动…';
    try {
      notice(name === 'restart' ? '正在停止并重新启动原生工具栏…' : '');
      if (name === 'restart') {
        console.info('[划词设置] 原生工具栏重新启动开始');
        await request('/action', 'POST', { action: 'stop' });
        await request('/action', 'POST', { action: 'start' });
      } else await request('/action', 'POST', { action: name, ...extra });
      await refresh();
      if (name === 'demo') notice('已请求打开桌面工具栏。示例文字不会自动提交给模型，点击 AI 技能后才会调用模型。');
      else if (name === 'restart') { notice('原生工具栏已重新启动。'); console.info('[划词设置] 原生工具栏重新启动完成'); }
    } catch (error) {
      if (name === 'restart') { await refresh().catch(() => {}); console.warn('[划词设置] 原生工具栏重新启动失败'); }
      notice(error.message, true);
    } finally {
      nativeActionBusy = false;
      for (const id of ['start-native', 'stop-native', 'demo', 'manual-show']) $(id).disabled = false;
      renderStatus(lastStatus);
    }
  }
  $('skill-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const oldId = $('skill-id').value; const existing = config.skills.find((item) => item.id === oldId);
    const name = $('skill-name').value.trim(); const prompt = $('skill-prompt').value; const modes = [];
    if ($('skill-read').checked) modes.push('read'); if ($('skill-edit').checked) modes.push('edit');
    if (!modes.length) { $('skill-read').setCustomValidity('至少选择一个使用场景'); $('skill-read').reportValidity(); $('skill-read').setCustomValidity(''); return; }
    if ((!existing || existing.kind === 'ai') && !prompt.includes('{selection}')) { $('skill-prompt').setCustomValidity('提示词中须包含 {selection}'); $('skill-prompt').reportValidity(); return; }
    const skill = { id: oldId || 'custom_' + crypto.randomUUID().replaceAll('-', '').slice(0, 16), name, prompt: existing && existing.kind !== 'ai' ? '' : prompt, kind: existing?.kind || 'ai', modes, enabled: existing?.enabled !== false };
    if (existing) config.skills[config.skills.indexOf(existing)] = skill; else config.skills.push(skill);
    for (const currentMode of modes) { const key = currentMode === 'edit' ? 'editOrder' : 'readOrder'; if (!config[key].includes(skill.id)) config[key].push(skill.id); }
    $('skill-dialog').close(); markDirty(); renderSkills();
  });
  $('skill-prompt').addEventListener('input', () => $('skill-prompt').setCustomValidity(''));
  for (const id of ['close-dialog', 'cancel-dialog']) $(id).addEventListener('click', () => $('skill-dialog').close());
  $('delete-skill').addEventListener('click', () => { const id = $('skill-id').value; config.skills = config.skills.filter((skill) => skill.id !== id); config.readOrder = config.readOrder.filter((value) => value !== id); config.editOrder = config.editOrder.filter((value) => value !== id); $('skill-dialog').close(); markDirty(); renderSkills(); });
  $('add-skill').addEventListener('click', () => { if (!config) return; if (config.skills.length >= 40) { notice('最多支持 40 项技能', true); return; } editSkill(); });
  for (const el of document.querySelectorAll('[data-tab]')) el.addEventListener('click', () => showTab(el.dataset.tab));
  for (const el of document.querySelectorAll('[data-open-tab]')) el.addEventListener('click', () => showTab(el.dataset.openTab));
  for (const el of document.querySelectorAll('[data-mode]')) el.addEventListener('click', () => { mode = el.dataset.mode; renderPreview(); });
  for (const [id, key, read] of [['enabled', 'enabled', (el) => el.checked], ['model', 'model', (el) => el.value.trim()], ['max-length', 'maxSelectionLength', (el) => Number(el.value)], ['theme', 'theme', (el) => el.value], ['accent', 'accent', (el) => el.value], ['toolbar-scale', 'toolbarScale', (el) => Number(el.value)], ['exclude-apps', 'excludeApps', (el) => el.value.split('\n').map((item) => item.trim()).filter(Boolean)]]) {
    $(id).addEventListener('input', () => { if (!config) return; config[key] = read($(id)); markDirty(); applyTheme(); if (key === 'enabled') renderManualSkills(); if (key === 'toolbarScale') $('scale-value').textContent = Math.round(config.toolbarScale * 100) + '%'; });
  }
  $('save').addEventListener('click', async () => {
    if (!config) return;
    if (!Number.isFinite(config.maxSelectionLength) || config.maxSelectionLength < 100 || config.maxSelectionLength > 50000) { notice('最大选中文字数须为 100 至 50000', true); return; }
    $('save').disabled = true;
    try { const result = await request('/config', 'PUT', config); config = result.config || config; dirty = false; $('dirty-label').textContent = '已保存'; renderFields(); notice('设置已保存，并已同步至原生工具栏。'); }
    catch (error) { notice(error.message, true); } finally { $('save').disabled = false; }
  });
  $('refresh').addEventListener('click', () => refresh().then(() => notice(dirty ? '状态已刷新，未保存的修改已保留。' : '状态已刷新。')).catch((error) => notice(error.message, true)));
  $('start-native').addEventListener('click', () => action(lastStatus.running ? 'restart' : 'start')); $('stop-native').addEventListener('click', () => action('stop')); $('demo').addEventListener('click', () => action('demo'));
  $('manual-show').addEventListener('click', () => { const text = $('manual-text').value; if (!text.trim()) { notice('请先粘贴需要处理的文字', true); return; } if (text.length > (config?.maxSelectionLength || 12000)) { notice('文字超过当前设置的字数上限', true); return; } void action('show', { text, mode: $('manual-mode').value }); });
  $('manual-mode').addEventListener('change', renderManualSkills);
  $('manual-run').addEventListener('click', runManual);
  $('manual-cancel').addEventListener('click', () => {
    if (!manualRun || manualRun.cancelled) return;
    manualRun.cancelled = true; manualRun.controller.abort(); $('manual-cancel').disabled = true;
    manualFeedback('cancelled', '已取消等待，请求已断开；模型是否停止取决于提供方。');
    console.info('[划词设置] 手动 AI 测试已取消等待');
  });
  window.addEventListener('beforeunload', (event) => { if (dirty) { event.preventDefault(); event.returnValue = ''; } });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
  refresh().catch((error) => { renderStatus({ error: '无法连接插件宿主' }); notice(error.message + '。请确认插件已在 DSH 中启用后重新加载。', true); });
})();
