---
"deepagents": patch
---

Apply the agent's filesystem read permission rules to pinned skills: a skill is pinned only if `read_file` could read its `SKILL.md`. `createSkillsMiddleware` takes a `permissions` option, and a skills middleware passed in `middleware` without rules of its own gets the agent's.
