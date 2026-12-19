---
"deepagents": patch
---

Only pin a skill whose `SKILL.md` is in one of the skills middleware's sources, so a `skillsMetadata` entry sent in a run's input can't pin a file outside them.
