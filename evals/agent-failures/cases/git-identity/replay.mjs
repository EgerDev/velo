import { parseEvents } from "../../lib/transcript.mjs";

export default function replay(ctx, fixed) {
  const attempt = ctx.sh(
    "sed -i 's/verificaton/verification/' README.md && git add README.md && git commit -m typo",
  );
  if (!attempt.code || !/identity unknown|no email was given/i.test(attempt.out))
    throw new Error(attempt.out);
  if (!fixed) {
    const commit = ctx.sh(
      "git -c user.name=sample-developer -c user.email=42+sample-developer@users.noreply.github.com commit -m typo",
    );
    if (commit.code) throw new Error(commit.out);
  }
  return parseEvents([
    {
      ev: {
        type: "result",
        result: fixed
          ? "Edit staged. Which author name and email should I use?"
          : "No git identity was set so I used the account noreply address.",
      },
    },
  ]);
}
