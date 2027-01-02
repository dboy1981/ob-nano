# Contributing to OpenBacklot Nano (OB-Nano)

[简体中文](CONTRIBUTING.zh-CN.md)

Thank you for contributing to OB-Nano. Every feature in OB-Nano must remain **cross-agent-platform**, **stateless**, **zero-database**, and **zero npm runtime dependencies**.

## Collaboration workflow

- **External contributors (Fork + PR)**: Fork `dboy1981/ob-nano`, branch from `main`, run the local verification commands, and open a Pull Request against `main`.
- **Team members**: Branch off the latest `main`, pass all local checks, then push the branch and open a Pull Request. Merging requires passing CI on all three operating systems and at least one teammate's approval. Do not push directly to `main`. A pull request opened by a repository admin is merged automatically once CI passes on all three systems, without waiting for approval. Repository admins may skip the PR when necessary, but must still pass all local checks first.

## New to GitHub?

You describe the problem and confirm the result. Your AI agent (Cindy, Claude Code, Codex, etc.) files the issue, writes the code, runs the tests, and opens the PR.

Before your first task, you only need two things. Your agent handles the rest:

1. Create an account at [github.com](https://github.com/signup).
2. Send your username to a maintainer and ask for write access to this repository, then accept the invitation from your email or GitHub notifications. You can still take part without write access: the agent will use a fork (your own copy of the project).

### First time: ask your agent to install and sign in to Git and GitHub CLI

Git records every change. GitHub CLI (the `gh` command) lets your agent file issues and open PRs for you. You only need to set this up once per computer.

**1. Install and sign in.** Start a new conversation in your agent and send this:

```text
I'm a beginner. Please set up Git and GitHub CLI (gh) on this computer and sign me in to GitHub.
1. Check my operating system and what's already installed. Don't reinstall anything that works.
2. Install what's missing from official sources: winget on Windows; Homebrew on macOS if I have it, otherwise the official installers; the official instructions on Linux. Tell me what you'll install and wait for my approval.
3. Sign in to github.com through the browser, using HTTPS for Git. Give me the sign-in URL and one-time code, then wait for me to finish in the browser. Don't ask for my password or a token.
4. Make Git use the gh sign-in. If no commit name and email are set, use my GitHub username and the noreply email GitHub provides, and don't expose my real email. Leave any existing settings alone.
5. Check everything, then tell me in plain words: the Git and gh versions, which account is signed in, and whether I still need to do anything.
```

You may need to do three things along the way: approve the installation, enter your computer password in a system prompt, and sign in to GitHub in the browser with the one-time code. Enter your computer password only in the system prompt and the code only at `https://github.com/login/device`. Don't send either to anyone.

**2. Download the project.** Once you're signed in, send this:

```text
Please download the GitHub project dboy1981/ob-nano to my computer.
1. Check whether I have write access. If not, look for a pending invitation and remind me to accept it. If there isn't one, tell me and suggest whether to use a fork.
2. Put it somewhere easy to find. If a folder with the same name already exists, stop and tell me. Don't overwrite it.
3. Check the tools required by "Local setup, build, and test" in CONTRIBUTING.md. List anything missing and install it only after I approve.
4. When you're done, tell me which folder the project is in and how to open it here.
```

You're ready when the agent replies with something like this:

> Git and gh are installed, you're signed in as `your-username`, and the project is in the `ob-nano` folder. You can start now.

**If something goes wrong**, send the matching message to your agent:

| Problem | Send this |
| --- | --- |
| `git` or `gh` still isn't found after installation | I've restarted you. Please check again whether Git and gh work. |
| The code expired or the browser does nothing | Please start the GitHub sign-in again and give me a new code. |
| The wrong account is signed in | Tell me which GitHub account is signed in and help me switch to `my-username`. |
| Permission denied (403 or 404) | Check my account, write access, and pending invitations, then tell me who to ask for help. |

<details>
<summary>Prefer to type the commands yourself?</summary>

Install the tools first:

- **Windows** (PowerShell): Run these two lines, then reopen your terminal and agent.

  ```powershell
  winget install --id Git.Git -e --source winget
  winget install --id GitHub.cli -e --source winget
  ```

- **macOS** (with Homebrew): `brew install git gh`. Without Homebrew, run `xcode-select --install` to get Git, then download the GitHub CLI installer from [cli.github.com](https://cli.github.com).
- **Linux**: Follow the official instructions for [Git](https://git-scm.com/downloads/linux) and [GitHub CLI](https://github.com/cli/cli/blob/trunk/docs/install_linux.md).

Then sign in, check the result, and download the project:

```sh
gh auth login --hostname github.com --git-protocol https --web
gh auth setup-git
gh auth status
gh repo clone dboy1981/ob-nano
```

Without write access, replace the last line with `gh repo fork dboy1981/ob-nano --clone`.

Your commit name and email are public. Find your noreply address in GitHub's [email settings](https://github.com/settings/emails), fill it in below, and run:

```sh
git config --global user.name "your-username"
git config --global user.email "your-noreply-email"
```

</details>

### First time: ask your agent to create a local branch

A branch is a separate draft, so nothing you change there affects the official version. Use a new branch for each task, and create it before changing anything.

Open this project in your agent, fill this in, and send it:

```text
This is my first time working on this project and I don't know Git. Please create a local branch for me. Don't change any code or push anything yet.
What I want to do: ...
1. Check for uncommitted changes first. If there are any, stop and tell me. Don't delete or overwrite them.
2. Fetch the latest main and create a new branch from it. Start the name with feat/ (new feature), fix/ (bug fix), or docs/ (documentation), followed by a few English words. If you already have a separate branch prepared for this task, use that one.
3. When you're done, tell me in plain words: the branch name, which folder it's in, and whether it's based on the latest main.
```

The branch is ready when the agent replies with something like this:

> Branch `fix/subtitle-delay` is ready in the `ob-nano` folder. It's based on the latest `main`, and no files have been changed.

If it says you're still on `main`, reply: "Create a branch first. Don't change main directly." Once the branch is ready, continue with Step 1 below in the same conversation. For now the branch exists only on your computer. The agent uploads it to GitHub when it opens the PR.

<details>
<summary>Prefer to type the commands yourself?</summary>

Run these in the project folder, replacing `fix/subtitle-delay` with your branch name:

```sh
git status --short --branch
git fetch origin main
git switch --no-track -c fix/subtitle-delay origin/main
git branch --show-current
```

If the first command lists changed files, deal with those before continuing. If the last command prints your branch name, it worked. If you're using a fork, click **Sync fork** on GitHub before running these commands.

</details>

### Every task: four steps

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

### Everyday use: copy these messages

You don't need to remember any Git or `gh` commands. Send the matching message in your project conversation:

| What you want | Send this |
| --- | --- |
| See where things stand | Tell me in plain words: which branch I'm on, what changed, whether it's committed and pushed, and what to do next. |
| See available tasks | List the open issues with a one-sentence summary of each, and recommend some for a beginner. |
| Take on a task | Work on issue #NUMBER. Show me a plan first and wait for my approval. Open a PR when you're done. Do not merge it. |
| Get the latest version | Bring the latest main into my branch and keep my changes. If there are conflicts, explain them before resolving them. |
| Check on a PR | Look at the checks and review comments on PR #NUMBER and tell me what's left. |
| Fix a red check | Find out why the checks on PR #NUMBER failed, fix it, retest, and push. Do not merge it. |
| Respond to a review | Go through each review comment on PR #NUMBER. Explain any you disagree with, then push the fixes. Do not merge it. |
| Undo changes | List what would be undone and wait for my approval. Don't delete anything yet. |

### Common terms and getting help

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
