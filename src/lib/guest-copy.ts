const sessionHelp = "If a download is blocked, you can add a YouTube session.";

/** One source of guest-mode language so the header, hero, vault, and login stay aligned. */
export const GUEST = {
  chip: "Guest",
  hero: "Paste a link or search YouTube.",
  noSession: `No YouTube session connected. ${sessionHelp}`,
  vaultTitle: "YouTube session (optional)",
  vaultBody: sessionHelp,
  save: "Guest save — YouTube cookies stay off",
  saveSigned: "Signed in — cookies apply only after you import them",
  login: `You can download as a guest. ${sessionHelp}`,
  continueGuest: "Continue as guest",
  rate: "Guest cap is about 12 files every 10 minutes. Wait for the timer — signing in does not skip a busy preview.",
  busy: "Lots of people are saving Full HD right now. Wait; signing in will not skip the line.",
  queue: "This preview is busy. One Save at a time. Recent will abort the previous transfer.",
} as const;
