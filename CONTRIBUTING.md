# Contributing to OpenBacklot Nano (OB-Nano)

[简体中文](CONTRIBUTING.zh-CN.md)

Thank you for contributing to OB-Nano. Every feature in OB-Nano must remain **cross-agent-platform**, **stateless**, **zero-database**, and **zero npm runtime dependencies**.

## Collaboration workflow

- **External contributors (Fork + PR)**: Fork `dboy1981/ob-nano`, branch from `main`, run the local verification commands, and open a Pull Request against `main`.
- **Team members**: Branch off the latest `main`, pass all local checks, then push the branch and open a Pull Request. Merging requires passing CI on all three operating systems and at least one teammate's approval. Do not push directly to `main`. Repository admins may skip the PR when necessary, but must still pass all local checks first.

## New to GitHub?

You describe the problem and confirm the result. Your AI agent (Cindy, Claude Code, Codex, etc.) files the issue, writes the code, runs the tests, and opens the PR.

Before your first task, ask a maintainer to help you set up a GitHub account, write access to this repository, and an agent that has this project open and is signed in to GitHub.

**Step 1: Describe the problem or idea.** Fill this in and send it to your agent:

```text
I'm new to GitHub. Please guide me through the process.
I'm trying to: ...
I expected: ...
What happens now: ...
Draft an issue for me to confirm, then fix it and open a PR. Do not merge it.
```

**Step 2: Check that the agent understood you.** It shows you the drafted issue first. If something is wrong, say so.

**Step 3: Try the result.** Follow the agent's instructions. If it isn't right, keep going, for example: "The subtitles are still half a second late."

**Step 4: Send the PR link to a teammate for review.** Once they approve, a maintainer merges it and you're done.

| Term | Think of it as |
| --- | --- |
| Issue | A task card describing what needs solving |
| Branch | A separate draft that can't break the official version |
| PR | A request that says "I'm done, please check this" |
| CI | Automatic checks: green means passed, red means there's a problem |
| Merge | Putting the draft into the official version |

If you see red, an error, or something confusing, send the link or a screenshot to your agent and ask: "Explain this in plain words and tell me whether I need to do anything."

## Local setup, build, and test

No `npm install` is needed (zero runtime dependencies). Prerequisites: Node.js 22.13+, `ffmpeg`, `ffprobe` (packages are written by a built-in zip writer, so no `zip` command is needed; the check script needs Python 3).

```sh
python3 .github/scripts/check-distribution.py source
npm run build:cindy -- --no-bump
npm run build:deepseek
npm test -- --test-concurrency=2
```

## Privacy and safety

- Never commit credentials, `.env` files, private media, local wiki directories (`.ob-wiki/`, `.ob-nano/`), or internal docs (`doc/`, `docs/`).
- All tests must run offline in temporary directories without calling paid APIs.

## License

Contributions are licensed under the [MIT License](LICENSE).
