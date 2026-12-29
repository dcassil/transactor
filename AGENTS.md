<!-- BEGIN SHORE GUARD -->
## Shore Guard
- Shore Guard checks your edits automatically after file edits, after shell commands and at the end of each turn. Fix the findings it reports. If those checks are unavailable or their hooks are untrusted in this session, run `pnpm run lint:guard -- <files>` after editing files and fix the reported findings.
  Edit-time checks are fast and partial, and the commit hook runs the full check.
- Never raise a ceiling in .shore/quality-caps.json. Extract code from files at their ceiling. If you reduced a capped file, run `npx --no-install shore-guard guards tighten` once before staging the final change.
- Keep import chains short: when splitting a file, make the new files siblings that the original file imports, not a chain where each new file imports the next; put shared types in leaf files that import nothing local.
- Do not add eslint-disable comments for shore-caps or shore-boundaries rules, and no blanket eslint-disable. Fix the finding instead.
- Work on a branch other than the protected branch.
- Commit normally and never bypass the commit hook. Before finishing, commit, push, then run `npx --no-install shore-guard verify` in the foreground and wait for it to finish.
- Exit codes — 0 pass, 1 findings, 2 configuration/internal, 3 auth, 4 remote unavailable, 5 quota, 6 user decision, 7 unsafe git state.
- Exit 4 (health check unavailable): finish the work, but open your final message to the user with the warning line from verify (`data.userWarning`). Do not retry verify in a loop.
<!-- END SHORE GUARD -->
