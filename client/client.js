(() => {
  'use strict';
  const loader = window.__ModuleLoader__;
  if (!loader) { console.warn('[dsh-selection-toolbar] DSH 模块加载器不可用'); return; }
  loader.load({
    id: 'dsh-selection-toolbar',
    factory(require) {
      const React = require('react');
      const h = React.createElement;
      const styles = `
        .dst-settings { width:100%; min-width:0; color:var(--dsw-alias-label-primary); font-size:14px; line-height:20px; }
        .dst-settings *, .dst-settings *::before, .dst-settings *::after { box-sizing:border-box; }
        .dst-settings p { margin:4px 0 0; }
        .dst-settings .dst-muted { color:var(--dsw-alias-label-secondary); font-size:12px; line-height:18px; }
        .dst-settings .dst-actions { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }
        .dst-settings .dst-header { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; padding-bottom:16px; }
        .dst-settings .dst-tabs { display:flex; flex-wrap:wrap; gap:8px; padding:0 0 12px; border-bottom:0.5px solid var(--dsw-alias-border-l2); }
        .dst-settings button { font:inherit; line-height:20px; color:inherit; cursor:pointer; }
        .dst-settings .dst-button { padding:6px 12px; border:0.5px solid var(--dsw-alias-border-l2); border-radius:8px; background:transparent; white-space:nowrap; }
        .dst-settings .dst-button:hover:not(:disabled) { background:var(--dsw-alias-interactive-bg-hover); }
        .dst-settings .dst-button[aria-pressed=true] { color:var(--dsw-alias-state-business-primary); border-color:var(--dsw-alias-state-business-primary); }
        .dst-settings .dst-primary { background:var(--dsw-alias-state-business-primary); color:var(--dsw-alias-label-on-color); border-color:transparent; }
        .dst-settings .dst-primary:hover:not(:disabled) { background:var(--dsw-alias-state-business-primary); filter:brightness(.94); }
        .dst-settings button:disabled, .dst-settings fieldset:disabled { opacity:.55; cursor:default; }
        .dst-settings .dst-form { border:0; margin:0; padding:0; min-width:0; }
        .dst-settings .dst-row { display:flex; align-items:center; justify-content:space-between; gap:24px; padding:16px 0; border-bottom:0.5px solid var(--dsw-alias-border-l2); }
        .dst-settings .dst-row > :first-child { flex:1; min-width:0; }
        .dst-settings .dst-stack { display:flex; flex-direction:column; gap:8px; padding:16px 0; }
        .dst-settings .dst-heading { margin:20px 0 4px; font-size:14px; font-weight:600; }
        .dst-settings input, .dst-settings textarea, .dst-settings select { font:inherit; color:var(--dsw-alias-label-primary); background:var(--dsw-alias-settings-card-fill); border:0.5px solid var(--dsw-alias-border-l2); border-radius:8px; padding:7px 10px; min-width:0; max-width:100%; }
        .dst-settings select { width:240px; }
        .dst-settings textarea { width:100%; resize:vertical; line-height:1.6; }
        .dst-settings input[type=number] { width:120px; }
        .dst-settings input[type=range] { width:150px; padding:0; accent-color:var(--dsw-alias-state-business-primary); }
        .dst-settings input[type=color] { width:44px; height:32px; padding:3px; }
        .dst-settings input[type=checkbox] { accent-color:var(--dsw-alias-state-business-primary); }
        .dst-settings .dst-switch { position:relative; flex:none; width:36px; height:20px; padding:0; border:0; border-radius:999px; corner-shape:round; background:var(--dsw-alias-interactive-bg-hover); }
        .dst-settings .dst-switch[aria-checked=true] { background:var(--dsw-alias-state-business-primary); }
        .dst-settings .dst-switch::after { content:''; position:absolute; width:16px; height:16px; top:2px; left:2px; border-radius:50%; corner-shape:round; background:var(--dsw-alias-switch-thumb); transition:transform .15s; }
        .dst-settings .dst-switch[aria-checked=true]::after { transform:translateX(16px); }
        .dst-settings .dst-notice { margin:12px 0; padding:10px 12px; border:0.5px solid var(--dsw-alias-border-l2); border-radius:8px; overflow-wrap:anywhere; }
        .dst-settings .dst-error { color:var(--dsw-alias-state-error-primary); }
        .dst-settings .dst-editor { margin:12px 0; padding:16px; border:0.5px solid var(--dsw-alias-border-l2); border-radius:12px; }
        .dst-settings .dst-editor label { display:flex; flex-direction:column; gap:6px; margin-bottom:12px; }
        .dst-settings .dst-check { display:inline-flex!important; flex-direction:row!important; align-items:center; gap:6px; margin:0!important; }
        .dst-settings .dst-skill-copy { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .dst-settings .dst-order { display:flex; align-items:center; gap:8px; padding:8px 0; border-bottom:0.5px solid var(--dsw-alias-border-l2); }
        .dst-settings .dst-order span { flex:1; min-width:0; overflow-wrap:anywhere; }
        .dst-settings .dst-result { white-space:pre-wrap; overflow-wrap:anywhere; padding:12px; border:0.5px solid var(--dsw-alias-border-l2); border-radius:8px; font:inherit; line-height:1.7; max-height:340px; overflow:auto; }
        @media(max-width:767px) { .dst-settings .dst-row { flex-wrap:wrap; gap:12px; } .dst-settings .dst-row > :first-child { flex-basis:55%; } .dst-settings select { width:100%; } }
      `;
      return {
        name: 'dsh-selection-toolbar',
        inject: ['slots'],
        apply(ctx) {
          const apiBase = new URL('api/selection-toolbar/', document.baseURI).href;
          const memory = { config: null, baseline: '', dirty: false, conflict: null, recovery: null, tab: 'general', editor: null, orderMode: 'read', excludeText: '', text: '', mode: 'read', result: '' };
          let clientToken = '';
          function useRemembered(key) {
            const [value, setValue] = React.useState(() => memory[key]);
            return [value, (next) => { memory[key] = typeof next === 'function' ? next(memory[key]) : next; setValue(memory[key]); }];
          }
          const skillsFor = (config, mode) => {
            const order = mode === 'edit' ? config.editOrder : config.readOrder;
            return config.skills.filter((skill) => skill.enabled && skill.modes.includes(mode)).map((skill, index) => ({ skill, rank: order.includes(skill.id) ? order.indexOf(skill.id) : order.length + index })).sort((a, b) => a.rank - b.rank).map((item) => item.skill);
          };
          const configFields = [
            { key: 'skills', keys: ['skills', 'readOrder', 'editOrder'], label: '技能与按钮顺序' },
            ...[['enabled', '划词工具栏启用状态'], ['model', '模型'], ['maxSelectionLength', '最大选中文字数'], ['theme', '工具栏主题'], ['accent', '工具栏强调色'], ['toolbarScale', '工具栏大小'], ['excludeApps', '排除应用']].map(([key, label]) => ({ key, keys: [key], label })),
          ];
          const fieldValue = (config, field) => field.keys.length === 1 ? config[field.key] : Object.fromEntries(field.keys.map((key) => [key, config[key]]));
          const sameValue = (left, right) => JSON.stringify(left) === JSON.stringify(right);
          function mergeConfig(base, local, latest) {
            const merged = { ...latest }; const conflicts = [];
            for (const field of configFields) {
              const before = fieldValue(base, field); const draft = fieldValue(local, field); const saved = fieldValue(latest, field);
              if (sameValue(draft, before)) continue;
              if (sameValue(saved, before) || sameValue(saved, draft)) {
                for (const key of field.keys) merged[key] = local[key];
              } else conflicts.push({ field, local: draft, saved });
            }
            return { latest, merged, conflicts };
          }
          function conflictSummary(key, value) {
            if (key === 'skills') {
              const names = value.skills.map((skill) => skill.name);
              return `${names.length} 项技能${names.length ? '：' + names.slice(0, 6).join('、') + (names.length > 6 ? '…' : '') : ''}；启用状态、提示词或顺序可能不同`;
            }
            if (key === 'enabled') return value ? '已启用' : '已停用';
            if (key === 'model') return value || '跟随 DSH 默认模型';
            if (key === 'maxSelectionLength') return `${value} 字`;
            if (key === 'theme') return ({ system: '跟随系统', light: '浅色', dark: '深色' })[value] || '已修改';
            if (key === 'accent') return '颜色已设置';
            if (key === 'toolbarScale') return `${Math.round(value * 100)}%`;
            if (key === 'excludeApps') return `${value.length} 个排除应用`;
            return '已修改';
          }
          function SettingsSection() {
            const [config, setConfig] = useRemembered('config');
            const [dirty, setDirty] = useRemembered('dirty');
            const [conflict, setConflict] = useRemembered('conflict');
            const [recovery, setRecovery] = useRemembered('recovery');
            const [tab, setTab] = useRemembered('tab');
            const [editor, setEditor] = useRemembered('editor');
            const [orderMode, setOrderMode] = useRemembered('orderMode');
            const [excludeText, setExcludeText] = useRemembered('excludeText');
            const [text, setText] = useRemembered('text');
            const [mode, setMode] = useRemembered('mode');
            const [result, setResult] = useRemembered('result');
            const [status, setStatus] = React.useState({});
            const [models, setModels] = React.useState([]);
            const [loading, setLoading] = React.useState(true);
            const [busy, setBusy] = React.useState('');
            const [notice, setNotice] = React.useState(null);
            const [feedback, setFeedback] = React.useState('');
            const [skillId, setSkillId] = React.useState('');
            const [running, setRunning] = React.useState(false);
            const alive = React.useRef(false);
            const pending = React.useRef(new Set());
            const lock = React.useRef(false);
            const run = React.useRef(null);
            const tell = (message, error = false) => { if (alive.current) setNotice({ message, error }); };
            async function request(path, method = 'GET', body, signal) {
              const controller = signal ? null : new AbortController();
              if (controller) pending.current.add(controller);
              try {
                const response = await fetch(apiBase + path, { method, credentials: 'same-origin', cache: 'no-store', signal: signal || controller.signal, headers: { 'content-type': 'application/json', 'x-selection-toolbar-client': '1', ...(clientToken ? { 'x-selection-toolbar-token': clientToken } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
                const value = await response.json().catch(() => ({}));
                if (!response.ok || value.error || value.ok === false) throw new Error(value.message || value.error || '请求失败，状态码：' + response.status);
                return value;
              } finally { if (controller) pending.current.delete(controller); }
            }
            async function refresh() {
              const state = await request('state');
              if (!alive.current) return;
              if (!state.config || !Array.isArray(state.config.skills)) throw new Error('宿主返回的配置不完整');
              clientToken = typeof state.clientToken === 'string' ? state.clientToken : '';
              setStatus(state.status || {}); setModels(Array.isArray(state.models) ? state.models : []);
              if ((!memory.dirty && !memory.editor) || !memory.config || sameValue(memory.config, state.config)) {
                memory.baseline = JSON.stringify(state.config); setConfig(state.config); setExcludeText(state.config.excludeApps.join('\n')); setDirty(false); setConflict(null);
              }
              return state;
            }
            React.useEffect(() => {
              alive.current = true;
              const beforeUnload = (event) => { if (memory.dirty || memory.editor) { event.preventDefault(); event.returnValue = ''; } };
              window.addEventListener('beforeunload', beforeUnload);
              void refresh().catch((error) => { if (error.name !== 'AbortError') tell('无法读取设置：' + error.message, true); }).finally(() => { if (alive.current) setLoading(false); });
              return () => {
                alive.current = false;
                for (const controller of pending.current) controller.abort();
                pending.current.clear();
                if (run.current) { run.current.cancelled = true; run.current.controller.abort(); window.clearTimeout(run.current.timer); }
                window.removeEventListener('beforeunload', beforeUnload);
              };
            }, []);
            function change(patch) { setConfig((current) => ({ ...current, ...patch })); setDirty(true); setConflict(null); }
            function resolveConflict(keepLocal) {
              if (!conflict || editor) return;
              const merged = { ...conflict.merged };
              if (keepLocal) for (const { field } of conflict.conflicts) for (const key of field.keys) merged[key] = conflict.local[key];
              setRecovery({ config: conflict.local, baseline: conflict.baseline });
              memory.baseline = JSON.stringify(conflict.latest); setConfig(merged); setExcludeText(merged.excludeApps.join('\n')); setDirty(true); setConflict(null);
              tell('冲突选择已应用到草稿，请核对后点击“保存设置”；保存前仍会检查最新配置。');
              console.info('[划词设置] 配置冲突已处理：' + (keepLocal ? '保留本地冲突项' : '采用已保存冲突项'));
            }
            function undoConflict() {
              if (!recovery || editor) return;
              memory.baseline = recovery.baseline; setConfig(recovery.config); setExcludeText(recovery.config.excludeApps.join('\n')); setDirty(true); setConflict(null); setRecovery(null);
              tell('已恢复冲突处理前的草稿，保存时会重新检查外部修改。');
            }
            async function work(name, callback) {
              if (lock.current || loading) return;
              lock.current = true; setBusy(name); setNotice(null);
              try { await callback(); } catch (error) { if (error.name !== 'AbortError') tell(error.message, true); }
              finally { lock.current = false; if (alive.current) setBusy(''); }
            }
            const button = (label, onClick, props = {}) => h('button', { type: 'button', className: 'dst-button', onClick, ...props }, label);
            const toggle = (label, checked, onChange) => h('button', { type: 'button', className: 'dst-switch', role: 'switch', 'aria-label': label, 'aria-checked': checked, onClick: () => onChange(!checked) });
            const row = (label, description, control) => h('div', { className: 'dst-row' }, h('div', null, h('div', null, label), description && h('p', { className: 'dst-muted' }, description)), control);
            const options = (values) => values.map(([value, label]) => h('option', { key: value, value }, label));
            const select = (label, value, values, onChange, props = {}) => h('select', { 'aria-label': label, value, onChange: (event) => onChange(event.target.value), ...props }, options(values));
            async function save() {
              if (!config || editor || !dirty) return;
              if (!Number.isInteger(config.maxSelectionLength) || config.maxSelectionLength < 100 || config.maxSelectionLength > 50000) { tell('最大选中文字数须为 100 至 50000 的整数。', true); return; }
              await work('save', async () => {
                const latest = await request('state');
                if (!alive.current) return;
                if (!latest.config || !Array.isArray(latest.config.skills)) throw new Error('宿主返回的配置不完整');
                const merged = mergeConfig(JSON.parse(memory.baseline), config, latest.config);
                if (merged.conflicts.length) {
                  setConflict({ ...merged, local: config, baseline: memory.baseline });
                  tell('设置已在其他页面更新，当前草稿已保留。请在下方选择冲突项的处理方式。', true);
                  console.info('[划词设置] 检测到配置冲突，已保留草稿');
                  return;
                }
                const value = await request('config', 'PUT', merged.merged);
                if (!alive.current) return;
                setConfig(value.config || merged.merged); memory.baseline = JSON.stringify(value.config || merged.merged); setExcludeText((value.config || merged.merged).excludeApps.join('\n')); setDirty(false); setConflict(null); setRecovery(null);
                console.info('[划词设置] 主程序设置已保存');
                let state;
                try { state = await refresh(); } catch { tell('设置已保存，暂时无法确认原生工具栏状态，请刷新状态。', true); return; }
                const nativeStatus = state?.status || value.status || {};
                if (!memory.config.enabled) tell('设置已保存，划词工具栏已停用。');
                else if (nativeStatus.error || !nativeStatus.running) tell('设置已保存，但原生工具栏尚未正常运行：' + (nativeStatus.error || '请重新启动后查看状态。'), true);
                else tell('设置已保存，原生工具栏运行中。');
              });
            }
            async function action(name, extra = {}) {
              if ((name === 'demo' || name === 'show') && (memory.dirty || memory.editor)) { tell('原生工具栏使用已保存设置，请先保存草稿后再体验。', true); return; }
              await work(name, async () => {
                console.info('[划词设置] 原生操作开始：' + name);
                if (name === 'restart') { await request('action', 'POST', { action: 'stop' }); await request('action', 'POST', { action: 'start' }); }
                else await request('action', 'POST', { action: name, ...extra });
                await refresh();
                tell(name === 'demo' || name === 'show' ? '已唤起桌面工具栏。点击 AI 技能后，文字才会提交给模型。' : '原生工具栏状态已更新。');
                console.info('[划词设置] 原生操作完成：' + name);
              });
            }
            function applySkill(event) {
              event.preventDefault();
              const name = editor.name.trim();
              if (!name || name.length > 16 || !editor.modes.length) { tell('技能名称须为 1 至 16 个字符，且至少选择一个场景。', true); return; }
              if (editor.kind === 'ai' && (!editor.prompt.includes('{selection}') || editor.prompt.length > 12000)) { tell('提示词须包含 {selection}，且不超过 12000 字符。', true); return; }
              const skill = { ...editor, name, id: editor.id || 'custom_' + crypto.randomUUID().replaceAll('-', '').slice(0, 16) };
              const next = { skills: editor.id ? config.skills.map((item) => item.id === editor.id ? skill : item) : [...config.skills, skill] };
              for (const [currentMode, key] of [['read', 'readOrder'], ['edit', 'editOrder']]) next[key] = skill.modes.includes(currentMode) && !config[key].includes(skill.id) ? [...config[key], skill.id] : config[key];
              change(next); setEditor(null); tell('技能修改已应用到草稿，请点击“保存设置”。');
            }
            function moveSkill(id, delta) {
              const visible = skillsFor(config, orderMode).map((skill) => skill.id);
              const index = visible.indexOf(id); const target = index + delta;
              if (index < 0 || target < 0 || target >= visible.length) return;
              const next = [...visible];
              [next[index], next[target]] = [next[target], next[index]];
              const key = orderMode === 'edit' ? 'editOrder' : 'readOrder';
              const hidden = config[key].filter((skillId) => !next.includes(skillId));
              change({ [key]: [...next, ...hidden] });
            }
            const available = config ? skillsFor(config, mode).filter((skill) => skill.kind === 'ai') : [];
            const selectedSkill = available.some((skill) => skill.id === skillId) ? skillId : available[0]?.id || '';
            async function runManual() {
              if (run.current || lock.current || !config || !config.enabled) return;
              if (!text.trim() || text.length > config.maxSelectionLength || !selectedSkill) { setFeedback('请填写上限以内的文字，并选择已启用的 AI 技能。'); return; }
              const current = { controller: new AbortController(), cancelled: false, timedOut: false, timer: null };
              run.current = current; setRunning(true); setResult(''); setFeedback('正在等待模型完整返回，可随时取消等待。');
              current.timer = window.setTimeout(() => { current.timedOut = true; current.controller.abort(); }, 125000);
              console.info('[划词设置] 手动 AI 测试开始');
              try {
                const value = await request('run', 'POST', { skillId: selectedSkill, text, mode, config }, current.controller.signal);
                if (current.controller.signal.aborted) throw new Error('请求已中止');
                if (typeof value.text !== 'string' || !value.text.trim()) throw new Error('模型没有返回有效文字');
                if (alive.current) { setResult(value.text); setFeedback('已完成，以下为模型返回的完整结果。'); }
                console.info('[划词设置] 手动 AI 测试完成');
              } catch (error) {
                if (alive.current) setFeedback(current.cancelled ? '已取消等待；模型是否停止取决于提供方。' : current.timedOut ? '等待模型超时，已断开请求。' : '测试失败：' + error.message);
                console.info('[划词设置] 手动 AI 测试已结束：' + (current.cancelled ? '用户取消' : current.timedOut ? '等待超时' : '请求失败'));
              } finally { window.clearTimeout(current.timer); run.current = null; if (alive.current) setRunning(false); }
            }
            const manualValid = config && config.enabled && text.trim() && text.length <= config.maxSelectionLength;
            const general = config && h('div', null,
              row('启用划词工具栏', '修改后保存生效。快捷键 Ctrl+Shift+Space 可重新读取当前选区。', toggle('启用划词工具栏', config.enabled, (enabled) => change({ enabled }))),
              row('原生进程', status.running ? '运行中 · Windows 原生进程已连接' : status.error || '当前未运行', h('div', { className: 'dst-actions' }, button(status.running ? '重新启动' : '启动', () => action(status.running ? 'restart' : 'start')), button('停止', () => action('stop'), { disabled: !status.running }))),
              row('体验工具栏', '使用已保存设置打开真实浮窗。修改配置后请先保存；不会自动调用模型。', button('体验工具栏', () => action('demo'), { disabled: dirty || Boolean(editor) })), 
              row('使用模型', '复用 DSH 已配置模型，原生进程不会接触模型密钥。', select('使用模型', config.model, [['', '跟随 DSH 默认模型'], ...models.map((item) => [item.id, item.name]), ...(config.model && !models.some((item) => item.id === config.model) ? [[config.model, '已保存的模型（当前不可用）']] : [])], (model) => change({ model }))),
              row('工具栏主题', '仅影响桌面工具栏；本页始终跟随 DSH 外观。', select('工具栏主题', config.theme, [['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']], (theme) => change({ theme }))),
              row('工具栏强调色', '用于原生工具栏与结果气泡。', h('input', { type: 'color', 'aria-label': '工具栏强调色', value: config.accent, onChange: (event) => change({ accent: event.target.value }) })),
              row('工具栏大小', Math.round(config.toolbarScale * 100) + '%', h('input', { type: 'range', 'aria-label': '工具栏大小', min: .8, max: 1.5, step: .05, value: config.toolbarScale, onChange: (event) => change({ toolbarScale: Number(event.target.value) }) })),
              row('最大选中文字数', '允许 100 至 50000 字。', h('input', { type: 'number', 'aria-label': '最大选中文字数', min: 100, max: 50000, step: 1, value: config.maxSelectionLength, onChange: (event) => change({ maxSelectionLength: Number(event.target.value) }) })),
              h('label', { className: 'dst-stack' }, '排除应用', h('span', { className: 'dst-muted' }, '每行填写一个进程名，例如 notepad.exe。在这些应用中不自动显示划词工具栏。'), h('textarea', { 'aria-label': '排除应用', rows: 3, value: excludeText, onChange: (event) => { setExcludeText(event.target.value); change({ excludeApps: event.target.value.split('\n').map((item) => item.trim()).filter(Boolean) }); } }))
            );
            const skills = config && h('div', null,
              h('div', { className: 'dst-header', style: { paddingTop: 16 } }, h('p', { className: 'dst-muted' }, '编辑技能、使用场景与按钮顺序。前 5 项直接显示，其余收进“更多”。'), button('添加技能', () => { setEditor({ id: '', name: '', prompt: '', kind: 'ai', modes: ['read', 'edit'], enabled: true }); setNotice(null); }, { disabled: Boolean(editor) || config.skills.length >= 40 })),
              editor && h('form', { className: 'dst-editor', onSubmit: applySkill, 'aria-label': editor.id ? '编辑技能' : '添加技能' },
                h('label', null, '技能名称', h('input', { autoFocus: true, required: true, maxLength: 16, value: editor.name, onChange: (event) => setEditor({ ...editor, name: event.target.value }) })),
                h('label', null, '提示词', h('textarea', { rows: 5, required: editor.kind === 'ai', disabled: editor.kind !== 'ai', maxLength: 12000, value: editor.prompt, placeholder: editor.kind === 'ai' ? '用 {selection} 引用选中文字' : '此技能在本地执行，无需提示词', onChange: (event) => setEditor({ ...editor, prompt: event.target.value }) })),
                h('div', { className: 'dst-actions', style: { marginBottom: 12 } }, ...[['read', '阅读时'], ['edit', '编辑时']].map(([value, label]) => h('label', { key: value, className: 'dst-check' }, h('input', { type: 'checkbox', checked: editor.modes.includes(value), onChange: (event) => setEditor({ ...editor, modes: event.target.checked ? [...editor.modes, value] : editor.modes.filter((item) => item !== value) }) }), label))),
                h('div', { className: 'dst-actions' }, h('button', { type: 'submit', className: 'dst-button dst-primary' }, '应用技能修改'), button('取消编辑', () => setEditor(null)), editor.id && button('移除技能', () => { change({ skills: config.skills.filter((item) => item.id !== editor.id), readOrder: config.readOrder.filter((id) => id !== editor.id), editOrder: config.editOrder.filter((id) => id !== editor.id) }); setEditor(null); tell('已从草稿移除，保存后生效。'); }))),
              ...config.skills.map((skill) => h('div', { key: skill.id, className: 'dst-row' }, h('div', null, h('div', null, skill.name), h('p', { className: 'dst-muted dst-skill-copy', title: skill.prompt }, skill.kind === 'ai' ? skill.prompt.replace(/\s+/g, ' ') : skill.kind === 'speak' ? '本地系统语音朗读' : '本地复制'), h('p', { className: 'dst-muted' }, skill.modes.map((value) => value === 'edit' ? '编辑时' : '阅读时').join(' · '))), h('div', { className: 'dst-actions' }, toggle('启用' + skill.name, skill.enabled, (enabled) => { change({ skills: config.skills.map((item) => item.id === skill.id ? { ...item, enabled } : item) }); if (editor?.id === skill.id) setEditor({ ...editor, enabled }); }), button('编辑', () => setEditor({ ...skill, modes: [...skill.modes] }), { 'aria-label': '编辑' + skill.name, disabled: Boolean(editor) })))),
              h('h3', { className: 'dst-heading' }, '按钮顺序'),
              select('调整顺序的场景', orderMode, [['read', '阅读时'], ['edit', '编辑时']], setOrderMode),
              ...skillsFor(config, orderMode).map((skill, index, list) => h('div', { key: skill.id, className: 'dst-order' }, h('span', null, String(index + 1) + '. ' + skill.name), button('↑', () => moveSkill(skill.id, -1), { 'aria-label': '上移' + skill.name, disabled: index === 0 }), button('↓', () => moveSkill(skill.id, 1), { 'aria-label': '下移' + skill.name, disabled: index === list.length - 1 }))),
              !skillsFor(config, orderMode).length && h('p', { className: 'dst-muted' }, '此场景暂无启用的技能。')
            );
            const manual = config && h('div', null,
              h('p', { className: 'dst-muted', style: { paddingTop: 16 } }, '测试使用当前草稿中的模型和技能。点击“测试 AI 技能”才会向模型发送下方文字。'),
              h('label', { className: 'dst-stack' }, '待处理文字', h('textarea', { 'aria-label': '待处理文字', rows: 5, value: text, disabled: running, onChange: (event) => setText(event.target.value), placeholder: '粘贴需要翻译、解释或润色的文字' })),
              h('div', { className: 'dst-actions' }, select('测试场景', mode, [['read', '阅读时'], ['edit', '编辑时']], setMode, { disabled: running }), select('测试技能', selectedSkill, available.length ? available.map((skill) => [skill.id, skill.name]) : [['', '暂无启用的 AI 技能']], setSkillId, { disabled: running })),
              h('div', { className: 'dst-actions', style: { marginTop: 16 } }, button(running ? '等待中…' : '测试 AI 技能', runManual, { className: 'dst-button dst-primary', disabled: running || !manualValid || !selectedSkill }), running && button('取消等待', () => { if (run.current) { run.current.cancelled = true; run.current.controller.abort(); setFeedback('正在取消等待…'); } }), button('用这段文字唤起工具栏', () => action('show', { text, mode }), { disabled: running || !manualValid || dirty || Boolean(editor) })),
              h('p', { className: 'dst-muted', style: { marginTop: 8 } }, '“用这段文字唤起工具栏”使用已保存设置；有草稿或技能正在编辑时，请先应用修改并保存。'),
              !config.enabled && h('p', { className: 'dst-muted' }, '请先启用划词工具栏后再测试。'),
              h('p', { role: 'status', 'aria-live': 'polite', style: { marginTop: 12 } }, feedback),
              result && h('div', { className: 'dst-result', 'aria-label': '测试结果' }, result)
            );
            return h('div', { className: 'dst-settings', 'aria-busy': loading || Boolean(busy) },
              h('style', null, styles),
              h('div', { className: 'dst-header' }, h('p', { className: 'dst-muted' }, loading ? '正在读取设置…' : dirty || editor ? '有未保存的修改 · 切换设置栏目会保留草稿' : '设置已保存'), h('div', { className: 'dst-actions' }, button('刷新状态', () => work('refresh', async () => { await refresh(); tell(memory.dirty ? '状态已刷新，未保存的修改已保留。' : '状态已刷新。'); }), { disabled: loading || Boolean(busy) || running }), button(busy === 'save' ? '保存中…' : '保存设置', save, { className: 'dst-button dst-primary', disabled: loading || !config || !dirty || Boolean(editor) || Boolean(busy) || running }))),
              h('div', { className: 'dst-tabs', 'aria-label': '划词工具栏配置分类' }, ...[['general', '常规设置'], ['skills', '技能管理'], ['manual', '测试技能']].map(([value, label]) => button(label, () => setTab(value), { key: value, 'aria-pressed': tab === value }))),
              notice && h('div', { className: 'dst-notice' + (notice.error ? ' dst-error' : ''), role: notice.error ? 'alert' : 'status' }, notice.message),
              conflict && h('div', { className: 'dst-editor', 'aria-label': '处理设置冲突' },
                h('p', null, '以下设置在本地草稿和已保存配置中均有修改：'),
                ...conflict.conflicts.map(({ field, local, saved }) => h('div', { key: field.key, className: 'dst-stack' }, h('strong', null, field.label), h('span', null, '本地草稿：' + conflictSummary(field.key, local)), h('span', null, '已保存：' + conflictSummary(field.key, saved)))),
                h('p', { className: 'dst-muted' }, '保留本地冲突项会替换上列外部改动。其他不冲突的修改会合并；这里只更新草稿，点击“保存设置”后才生效。'),
                h('div', { className: 'dst-actions', style: { marginTop: 12 } }, button('保留本地冲突项，合并其他最新设置', () => resolveConflict(true), { disabled: Boolean(editor) || Boolean(busy) || running }), button('采用已保存冲突项，保留其他本地修改', () => resolveConflict(false), { disabled: Boolean(editor) || Boolean(busy) || running }))),
              recovery && h('div', { className: 'dst-notice' }, h('p', { className: 'dst-muted' }, '保存前可恢复冲突处理前的草稿；恢复会撤回处理冲突后的草稿修改。'), button('恢复冲突处理前的草稿', undoConflict, { disabled: Boolean(editor) || Boolean(busy) || running })),
              !config && !loading && h('p', { className: 'dst-muted', style: { marginTop: 16 } }, '无法连接划词工具栏插件。请确认插件已启用，然后刷新状态。'),
              config && h('fieldset', { className: 'dst-form', disabled: loading || Boolean(busy) }, tab === 'skills' ? skills : tab === 'manual' ? manual : general)
            );
          }
          ctx.slots.inject('settings.section', function* () {
            yield ctx.slots.register({ name: 'settings.section', id: 'selection-toolbar-config', order: 35, label: () => 'AI 划词工具栏', inject: () => ({}) }, SettingsSection);
          });
          console.info('[dsh-selection-toolbar] 主程序原生设置栏目已注册');
        }
      };
    }
  });
})();
