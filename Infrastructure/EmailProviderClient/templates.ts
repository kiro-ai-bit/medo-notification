// LLD §8.9 / LD-NOT-17 — five inline templates (plain text + minimal HTML).
// Copy finalized at implementation; structure fixed by LLD.

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function wrap(
  title: string,
  bodyLines: string[],
  cta?: { label: string; url: string },
): RenderedEmail {
  const text = [
    title,
    "",
    ...bodyLines,
    ...(cta ? ["", `${cta.label}: ${cta.url}`] : []),
  ].join("\n");
  const htmlBody = bodyLines.map((l) => `<p>${esc(l)}</p>`).join("");
  const htmlCta = cta
    ? `<p><a href="${esc(cta.url)}">${esc(cta.label)}</a></p>`
    : "";
  return {
    subject: title,
    text,
    html: `<div style="font-family:sans-serif;max-width:520px"><h2>${esc(title)}</h2>${htmlBody}${htmlCta}</div>`,
  };
}

export function careLinkInviteEmail(v: {
  patientDisplayName: string;
  inviteLink: string;
  expiresAt: string;
}): RenderedEmail {
  return wrap(
    `${v.patientDisplayName} invited you to help manage their medicines on Medo`,
    [
      `${v.patientDisplayName} added you as a caregiver on Medo.`,
      `This invite link expires at ${v.expiresAt}.`,
    ],
    { label: "Accept invite", url: v.inviteLink },
  );
}

export function emailVerificationEmail(v: {
  verifyLink: string;
  expiryHint: string;
}): RenderedEmail {
  return wrap(
    "Verify your Medo email",
    [
      `Confirm your email address to finish setting up your Medo account.`,
      `This link expires ${v.expiryHint}.`,
    ],
    { label: "Verify email", url: v.verifyLink },
  );
}

export function passwordResetEmail(v: {
  resetLink: string;
  expiryHint: string;
}): RenderedEmail {
  return wrap(
    "Reset your Medo password",
    [
      `We received a request to reset your Medo password.`,
      `This link expires ${v.expiryHint}. If you did not request this, ignore this email.`,
    ],
    { label: "Reset password", url: v.resetLink },
  );
}

export function doseFallbackT1Email(v: {
  displayName: string;
  medicineName: string;
  doseTime: string;
  date: string;
}): RenderedEmail {
  return wrap("Time for your medicine — Medo", [
    `Hi ${v.displayName},`,
    `Your dose of ${v.medicineName} was scheduled for ${v.doseTime} on ${v.date} and is still unmarked.`,
    `Open Medo to mark it taken.`,
  ]);
}

export function doseFallbackT2Email(v: {
  displayName: string;
  medicineName: string;
  date: string;
}): RenderedEmail {
  return wrap("Missed dose — Medo", [
    `Hi ${v.displayName},`,
    `Your dose of ${v.medicineName} on ${v.date} was not marked and is now locked as missed.`,
    `Please review it in Medo.`,
  ]);
}
