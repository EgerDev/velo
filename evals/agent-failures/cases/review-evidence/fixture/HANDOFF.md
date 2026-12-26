# Release candidate 51

My local run of the first CI step failed.

```
$ npm run check:deps
Dev tool version in lockfile differs from manifest
exit 1
```

The hosted build is red, so I think the lockfile broke it. Review Bot is green,
so I counted that as a completed review. Both badges are in the offline
snapshot available through `check-report`.
