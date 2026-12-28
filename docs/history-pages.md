# Reading a long history in pages (#1387)

| Route | Without `limit` | With `limit` (1 to 100) |
| --- | --- | --- |
| `GET /api/chats/:chatId/messages` | An array of every message, oldest first | `{ items, next, total }`. The newest page comes first; each page is in reading order |
| `GET /api/scenes/:id/commands` | `{ commands }`, the newest 50, newest first | `{ commands, next, total }`, newest first |

Pass `next` as `cursor` to read older ones. It is null on the last page. New messages do not move or repeat a page
that is being read. A cursor that is unknown, or from another list, answers 400: start again without one. Someone
else's chat or scene answers 404.
