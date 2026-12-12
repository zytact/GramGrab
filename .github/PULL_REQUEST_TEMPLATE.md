## Summary

<!-- Briefly explain what changed and why. -->

<!-- Closes #<issue_number> -->

## Verification

<!-- Describe how you verified this change: commands run, flows exercised, or evidence. -->

## Checklist

- [ ] Linked an issue if this adds a new feature or unsolicited refactor
- [ ] `vp run check`, `vp test run`, `vp run fallow`, and `vp run build` pass, plus `vp run verify:whatsapp-packages` if the manifest or build changed
- [ ] Ran an adversarial code review and resolved confirmed findings
- [ ] Ran `verify-gramgrab` end to end for behavior changes, or confirmed no runtime behavior changed
- [ ] No real usernames, using only `instagram` in tests, fixtures, and docs, no `.repos/` edits, and no manual `CHANGELOG.md` or `package.json` version edits
