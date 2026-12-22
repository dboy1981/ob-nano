# Contributing to OpenBacklot Nano (OB-Nano)

[简体中文](CONTRIBUTING.zh-CN.md)

Thank you for contributing to OB-Nano. Every feature in OB-Nano must remain **cross-agent-platform**, **stateless**, **zero-database**, and **zero npm runtime dependencies**.

## Collaboration workflow

- **External contributors (Fork + PR)**: Fork `dboy1981/ob-nano`, branch from `main`, run the local verification commands, and open a Pull Request against `main`.
- **Internal development**: Work on a feature/fix branch off the latest `main`. Once all builds, distribution checks, and tests pass, commit and merge cleanly into `main` (or open a PR for remote CI + CodeRabbit review).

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
