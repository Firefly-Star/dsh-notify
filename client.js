/**
 * dsh-notify browser half: the per-tag settings page on the plugin's detail.
 *
 * DSH's Settings document owns the shipped profile rows; a third-party
 * bundle's Config schema does not reliably become a settings namespace. This
 * page therefore talks to the plugin's own tiny Host route:
 *
 *   GET  /dsh-notify/settings
 *   POST /dsh-notify/settings   { key: boolean } | { reset: true }
 *
 * The Host route persists under $DSH_HOME/storages and updates the same config
 * object the question/turn watchers read, so a checkbox takes effect on the
 * next event without a restart.
 */

window.__ModuleLoader__.load({
	id: 'dsh-notify',
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;

		const React = require('react');
		const h = React.createElement;

		const NS = 'dsh-notify.settings';
		const ENDPOINT = '/dsh-notify/settings';
		// The bundle patch's insert row is reported as `include:dsh-notify` by
		// the plugin inventory; older compositions used the bare row id.
		const CONFIG_KEYS = ['dsh-notify#include:dsh-notify', 'dsh-notify#dsh-notify'];

		const zh = {
			summary: '选择哪些事件进入通知列表',
			hint: '勾选后立刻保存；通知列表本身不受主题影响。',
			loading: '正在读取设置…',
			unavailable: '读不到通知设置，检查 dsh-notify 是否在运行。',
			saving: '保存中…',
			saved: '已保存',
			reset: '恢复默认',
			'field.notifyQuestions': '提问（需要你回答）',
			'field.notifyPlanReview': '计划待审批',
			'field.notifyAgentPing': 'agent 主动通知（notify_user）',
			'field.notifyTurnComplete': '任务完成',
			'field.notifyTurnError': '任务失败（超时 / ECANCELED / 供应商错误）',
			'field.notifyTurnAborted': '已中断（你按了停止）',
			'field.notifyTurnBlocked': '被阻塞',
			'field.notifyTurnMaxTokens': '达到输出上限',
			'field.notifyTurnInterrupted': '异常中断（崩溃恢复）',
			'field.includeSubagents': '子 agent 的完成 / 失败也通知',
			'desc.notifyQuestions': '默认开',
			'desc.notifyPlanReview': '默认开',
			'desc.notifyAgentPing': '默认开',
			'desc.notifyTurnComplete': '默认关，每个 prompt 都结束一轮',
			'desc.notifyTurnError': '默认开',
			'desc.notifyTurnAborted': '默认关',
			'desc.notifyTurnBlocked': '默认关',
			'desc.notifyTurnMaxTokens': '默认关',
			'desc.notifyTurnInterrupted': '默认关',
			'desc.includeSubagents': '默认关',
		};

		const en = {
			summary: 'Choose which events enter the notification list',
			hint: 'Changes save immediately.',
			loading: 'Reading settings…',
			unavailable: 'Could not read dsh-notify settings; is the plugin running?',
			saving: 'Saving…',
			saved: 'Saved',
			reset: 'Reset to defaults',
			'field.notifyQuestions': 'Questions (your answer is needed)',
			'field.notifyPlanReview': 'Plan awaiting review',
			'field.notifyAgentPing': 'Agent ping (notify_user)',
			'field.notifyTurnComplete': 'Turn completed',
			'field.notifyTurnError': 'Turn failed (timeout / ECANCELED / provider error)',
			'field.notifyTurnAborted': 'Turn cancelled (you pressed stop)',
			'field.notifyTurnBlocked': 'Turn blocked',
			'field.notifyTurnMaxTokens': 'Output-token ceiling',
			'field.notifyTurnInterrupted': 'Crash-interrupted turn',
			'field.includeSubagents': 'Include subagent children',
			'desc.notifyQuestions': 'on by default',
			'desc.notifyPlanReview': 'on by default',
			'desc.notifyAgentPing': 'on by default',
			'desc.notifyTurnComplete': 'off by default; every prompt ends a turn',
			'desc.notifyTurnError': 'on by default',
			'desc.notifyTurnAborted': 'off by default',
			'desc.notifyTurnBlocked': 'off by default',
			'desc.notifyTurnMaxTokens': 'off by default',
			'desc.notifyTurnInterrupted': 'off by default',
			'desc.includeSubagents': 'off by default',
		};

		const FIELDS = [
			'notifyQuestions',
			'notifyPlanReview',
			'notifyAgentPing',
			'notifyTurnComplete',
			'notifyTurnError',
			'notifyTurnAborted',
			'notifyTurnBlocked',
			'notifyTurnMaxTokens',
			'notifyTurnInterrupted',
			'includeSubagents',
		];

		const CSS = [
			'.dsh-notify-settings{padding:4px 0 10px;color:var(--dsw-alias-label-primary);font:inherit;}',
			'.dsh-notify-settings-hint{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;margin:0 0 10px;}',
			'.dsh-notify-settings-row{display:flex;align-items:center;justify-content:space-between;gap:16px;',
			'padding:9px 0;border-bottom:.5px solid var(--dsw-alias-border-l2);cursor:pointer;}',
			'.dsh-notify-settings-row:last-of-type{border-bottom:0;}',
			'.dsh-notify-settings-label{display:flex;flex-direction:column;gap:2px;min-width:0;}',
			'.dsh-notify-settings-title{font-size:13px;line-height:20px;}',
			'.dsh-notify-settings-desc{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:17px;}',
			'.dsh-notify-settings-row input{width:16px;height:16px;accent-color:var(--dsw-alias-state-business-primary);',
			'flex:none;cursor:pointer;}',
			'.dsh-notify-settings-footer{display:flex;align-items:center;gap:10px;margin-top:10px;}',
			'.dsh-notify-settings-status{color:var(--dsw-alias-label-tertiary);font-size:12px;}',
			'.dsh-notify-settings-reset{border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);',
			'background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;',
			'padding:4px 10px;cursor:pointer;}',
			'.dsh-notify-settings-reset:hover{background:var(--dsw-alias-interactive-bg-hover);}',
		].join('');

		function installStyles(ctx) {
			if (typeof document === 'undefined' || document.head === null) return;
			const style = document.createElement('style');
			style.dataset.plugin = 'dsh-notify';
			style.textContent = CSS;
			document.head.appendChild(style);
			ctx.effect(() => () => style.remove(), 'dsh-notify: settings styles');
		}

		function readSettings() {
			return fetch(ENDPOINT, { credentials: 'same-origin' }).then((response) => {
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				return response.json();
			});
		}

		function writeSettings(patch) {
			return fetch(ENDPOINT, {
				method: 'POST',
				credentials: 'same-origin',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(patch),
			}).then((response) => {
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				return response.json();
			});
		}

		function SettingsCard(props) {
			const t = props.t;
			const [settings, setSettings] = React.useState(null);
			const [error, setError] = React.useState('');
			const [busy, setBusy] = React.useState(false);
			const [status, setStatus] = React.useState('');

			React.useEffect(() => {
				let live = true;
				readSettings().then((value) => {
					if (live) setSettings(value.settings);
				}).catch(() => {
					if (live) setError(t('unavailable'));
				});
				return () => { live = false; };
			}, []);

			if (props.view === 'summary') return t('summary');
			if (error !== '') return h('p', { className: 'dsh-notify-settings-hint' }, error);
			if (settings === null) return h('p', { className: 'dsh-notify-settings-hint' }, t('loading'));

			const toggle = (key) => {
				const value = settings[key] !== true;
				setSettings({ ...settings, [key]: value });
				setBusy(true);
				setStatus(t('saving'));
				writeSettings({ [key]: value }).then((response) => {
					setSettings(response.settings);
					setStatus(t('saved'));
					setBusy(false);
				}).catch(() => {
					setStatus(t('unavailable'));
					setBusy(false);
				});
			};

			const reset = () => {
				setBusy(true);
				setStatus(t('saving'));
				writeSettings({ reset: true }).then((response) => {
					setSettings(response.settings);
					setStatus(t('saved'));
					setBusy(false);
				}).catch(() => {
					setStatus(t('unavailable'));
					setBusy(false);
				});
			};

			return h('div', { className: 'dsh-notify-settings' }, [
				h('p', { className: 'dsh-notify-settings-hint', key: 'hint' }, t('hint')),
				...FIELDS.map((key) => h('label', { className: 'dsh-notify-settings-row', key }, [
					h('span', { className: 'dsh-notify-settings-label' }, [
						h('span', { className: 'dsh-notify-settings-title', key: 'title' }, t(`field.${key}`)),
						h('span', { className: 'dsh-notify-settings-desc', key: 'desc' }, t(`desc.${key}`)),
					]),
					h('input', {
						type: 'checkbox',
						checked: settings[key] === true,
						disabled: busy,
						onChange: () => toggle(key),
					}),
				])),
				h('div', { className: 'dsh-notify-settings-footer', key: 'footer' }, [
					h('button', {
						type: 'button',
						className: 'dsh-notify-settings-reset',
						disabled: busy,
						onClick: reset,
						key: 'reset',
					}, t('reset')),
					status === '' ? null : h('span', { className: 'dsh-notify-settings-status', key: 'status' }, status),
				]),
			]);
		}

		function apply(ctx) {
			const t = ctx.locale.bind(NS);
			ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-notify: settings dictionary');
			installStyles(ctx);

			ctx.effect(() => ctx.slots.inject('plugins.row.config', () => {
				const disposers = CONFIG_KEYS.map((key) => ctx.slots.register({
					name: 'plugins.row.config',
					key,
					locale: NS,
					inject: () => ({ t }),
				}, SettingsCard));
				return () => {
					for (const dispose of disposers) dispose();
				};
			}), 'dsh-notify: settings page');
		}

		exports.apply = apply;
		exports.inject = ['slots', 'locale'];
		return module.exports;
	},
});
