# Changelog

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
