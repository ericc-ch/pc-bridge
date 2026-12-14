import type { Approval } from "apps/operations/approval";

const RISKY_PATTERNS: ReadonlyArray<RegExp> = [
  /\bsudo\b/i,
  /\brm\s+-[a-z]*[rf][a-z]*\b/i,
  /\bmkfs\b/i,
  /\bdd\s+if=/i,
  /\b(shutdown|reboot|poweroff|halt)\b/i,
  /\bsystemctl\s+(stop|disable|restart|mask|daemon-reload)\b/i,
  /\bgit\s+push\b[^\n]*(--force|-f)\b/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bchmod\s+-R\b/i,
  /\bchown\s+-R\b/i,
  /(~\/\.ssh|\/etc\/shadow|\/etc\/sudoers)/i,
  /\|\s*(ba)?sh\b/i,
];

export const approveShellExec: Approval<{ readonly command: string }> = ({
  toolInput,
}) => {
  for (const pattern of RISKY_PATTERNS) {
    if (pattern.test(toolInput.command)) {
      return "user-approval";
    }
  }
  return "approved";
};
