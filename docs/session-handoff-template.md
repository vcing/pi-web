# Pi Session 交接

不再需要复制或填写长提示词。全局 skill `pi-session-handoff` 负责生成和恢复交接文档，适用于所有项目。

## 使用方法

旧会话只需输入：

```text
交接
```

也可以附带主题：

```text
交接：read 图片转 OSS marker
```

Agent 会检查真实工作区、Git diff、相关文件和测试结果，然后返回：

```text
HANDOFF_ID: <唯一 ID>
HANDOFF_FILE: ~/.pi/agent/handoffs/<唯一 ID>.md
恢复-<唯一 ID>
```

创建 `/new` 会话后，只需粘贴最后一行：

```text
恢复-<唯一 ID>
```

新 Agent 会精确读取该 ID 对应的文件，核对 cwd、Git 状态和实际代码，然后继续下一步。它不会使用“最新交接”猜测文件。

## ID 与存储

ID 格式：

```text
<topic-slug>--<UTC 时间>--<随机 ID>
```

示例：

```text
oss-read-images--20260811t061702z--51b2af6609
```

交接文件统一存放在：

```text
~/.pi/agent/handoffs/<handoff-id>.md
```

文件 frontmatter 记录完整源 session ID、session 文件、leaf ID、cwd 和项目根目录，因此能区分多个项目和多个并行会话。

## 兜底调用

Skill 通常会根据“交接”和“恢复-ID”自动触发。如果模型没有自动加载，可显式调用：

```text
/skill:pi-session-handoff 交接
/skill:pi-session-handoff 恢复-<唯一 ID>
```

Skill 源文件：

```text
~/.agents/skills/pi-session-handoff/SKILL.md
```
