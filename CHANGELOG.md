# Changelog

## 0.5.1

- Register the settings route through `ctx.inject(['webServer'])` when the Web
  carrier is not composed yet at plugin apply time. A plain `ctx.get` there
  returned undefined and silently skipped the route.

## 0.5.0

- The settings page now talks to a small Host route
  (`/dsh-notify/settings`) instead of relying on a settings namespace that
  third-party bundle rows do not reliably expose.
- Switches persist to `$DSH_HOME/storages/dsh-notify-settings.json` and apply
  to the next question/turn event without a restart.
- The Configure chevron is registered for both row-key shapes and no longer
  depends on `configForms` being served.

## 0.4.1

- Use the row configuration page's `form.state` / `form.mutate` API instead of
  injecting a second form controller.
- Keep hooks stable between the summary and page renderings.

## 0.4.0

- Add a browser settings page: the plugin detail gets a Configure chevron and
  the per-tag switches render as checkboxes bound to the Host Config schema.
- Changes write immediately through `configForms`.

## 0.3.0

- Add `turn/end` notifications with distinct tags: completed, failed, aborted,
  blocked, max-tokens, interrupted.
- Add a plugin settings schema so each tag can be switched on/off globally.
- Keep `notify_user` and questions on by default; turn completion off by default
  and turn failure on by default.
- Skip subagent child turns by default (`includeSubagents` opt-in).
- The helper renders the new tags with their own glyph and accent colors.

## 0.2.0

- Notification list rows carry only the conversation, the kind (question /
  agent notification) and the arrival time.
- Reading a row removes it without opening a browser; the list has no session
  jump.
- The header can be dragged to move the list.
- Light/dark colors follow DSH's `ui-theme` preference; `system` resolves
  through the Windows app theme.
- An empty list collapses to the tray automatically.
- `notify_user` is a no-argument agent ping.
- The helper is compiled in place with the in-box .NET Framework csc and
  replaced safely while an older helper is still running.

## 0.1.0

- Initial implementation: bottom-left cards for `ask_user_question`,
  `exit_plan_mode` and an agent-callable notification tool.
