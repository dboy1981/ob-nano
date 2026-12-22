## What changed and why?

<!-- Describe the user-visible problem, the fix, and any linked issue (e.g. Fixes #123). -->

## How to verify

<!-- Give steps, expected results, and the commands you ran. Mention skipped checks and why. -->
- Agent platform(s) & OS:
- Steps and results:
- Tests & builds (`check:source`, `build:cindy`, `build:deepseek`, `npm test`):

## Cross-platform, compatibility, and privacy

- [ ] Verified this change works through standard stateless MCP (`bin/ob-nano.js`) across Agent platforms (no platform-exclusive core logic).
- [ ] Kept zero npm runtime dependencies, zero database, and zero web console.
- [ ] Added regression coverage and updated `README.md` / `README.zh-CN.md` if user-facing behavior changed.
- [ ] Removed local paths, credentials, private wiki/project data, internal docs (`docs/`), and unapproved media from the diff.
