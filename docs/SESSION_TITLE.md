# 会话标题自动生成

aer 在交互模式下会自动为新会话生成一个简短标题，写入会话文件并显示在 banner、footer、终端标题和 Resume 列表中。未生成或生成失败时，界面继续回退显示首条用户消息。

## 触发时机

在 `AgentSession.prompt()` 开始一轮全新对话（非 `steer` / `followUp`）时检查：

- `source === "interactive"`（仅交互模式；`print` / JSON / RPC 不触发）
- 当前会话没有显式名称（`sessionName === undefined`）
- 当前没有正在进行的标题生成

满足条件就启动后台标题请求，并**立即继续执行主 agent**，两者并行运行，不阻塞主流程。

- 标题文本来源：优先取会话历史中的首条用户消息（因此 Resume 的未命名旧会话会在下一次交互输入时补标题）；没有历史时使用当前输入。
- 每个会话同时只允许一个标题请求；主 agent 结束后标题仍可继续等待返回。
- 已命名会话不会再次自动生成；标题失败/被中止后，下一次全新的交互输入会再次尝试。

## 提示词与请求

实现位于 `packages/harness/src/agent-session/title.ts`：

- System prompt 复用 opencode 的 `PROMPT_TITLE`（要求只回复一行标题、3–5 个词、句子式大小写、保留标识符、与输入同语言，并附带示例）。
- 请求只包含一条 user 消息，按 opencode 的格式包装：

  ```text
  Here is the first message of the conversation:

  <message>
  ...
  </message>

  Reply with only the title.
  ```

- 不带工具。
- 输出解析：取第一条非空行，去掉首尾空白；超过 100 字符时截断为 97 字符 + `...`。

## 模型与思考档位

- 使用用户当前选择的会话模型（`session.model`）。
- 取该模型 `getSupportedThinkingLevels()` 的最低档位：
  - 若最低档位是 `off`，则不传 `reasoning`，即关闭思考；
  - 模型不支持 `off` 时退回到最低可用档位（如 `minimal`）。

## 存储与界面更新

- 生成成功后调用 `session.setSessionName(title)`：
  - 向会话 JSONL 追加一条 `session_info` 条目；
  - 发出 `session_info_changed` 事件。
- Banner、footer、终端标题与 Resume 列表都读取同一个 `sessionName`，自动刷新。
- 未命名时显示回退：`getSessionTitle()` / Resume 使用首条用户消息作为展示标题。

## 手动重命名优先

参考 opencode 的并发保护：

- `setSessionName()` 会自增 `sessionNameRevision` 并中止正在进行的标题请求（`AbortController`）。
- 标题返回时再次校验：若期间发生过重命名（revision 变化）或已有名称，则丢弃生成结果。
- `dispose()` 时也会中止未完成的标题请求。
- 交互模式 Resume 中按 `Ctrl+R` 重命名当前会话同样走 `setSessionName()`，会覆盖并取消进行中的自动标题；重命名其它会话则直接向对应会话文件追加 `session_info`。

## 失败处理

- 模型报错、请求中止、空输出或异常都静默返回 `undefined`，不会抛出到主流程，也不会改动会话状态。
- 标题请求不计入对话消息，不进入 transcript，也不影响主 agent 的消息历史。

## 相关文件

- `packages/harness/src/agent-session/title.ts`：提示词、请求构造、标题解析
- `packages/harness/src/agent-session/session.ts`：触发条件、并行调用、手动重命名保护、`dispose()` 清理
- `packages/harness/src/modes/interactive/interactive-mode.ts`：无名称时的显示回退、当前会话重命名入口
- `packages/harness/test/agent-session/title.test.ts`：并行生成、手动重命名优先、最低思考档位、非交互/已命名跳过
