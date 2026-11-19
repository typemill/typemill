---
description: Review a Task
---

Read /tasks/$ARGUMENTS and review its implementation plan.

**Planning**

- If no plan exists: create one if the description is clear. If it is unclear or missing key information, ask before reading any files.
- Append your review, improvements and (for implementation tasks) test scenarios to the task file.
- Keep answers and task appendices concise, no restating of the task description.
- Then stop and wait for my confirmation. Do not change code before it.

**Approval required before each of these, asked separately:**

- Updating documentation
- Writing Playwright tests
- Running Playwright tests (targeted tests only, never the full suite or regression runs)

**Rules**

- Ask before reading more than 3 files.
- Never update translation files
- Never fix unrelated errors or tasks you find. Ask me to create a new task instead.
- If a test still fails after 3 fix attempts, stop and report.
- When done, append a short implementation report to the task.