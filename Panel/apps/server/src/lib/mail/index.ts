import { onTwoFactorChange } from "../auth-events.js";
import { mailConfig, syncedMailboxes } from "./config.js";
import { noticeTwoFactorChange } from "./notices.js";
import { startInboundSync } from "./imap-sync.js";
import { startOutboundWorker } from "./queue.js";
import { startMailScheduler } from "./scheduler.js";

/** Starts sending, the IMAP copy and the scans. Without any mailbox password nothing starts, so a
 * dev setup or a server without the mail variables behaves exactly as before. */
export function startMail(): void {
  const config = mailConfig();
  const mailboxes = syncedMailboxes(config);
  if (mailboxes.length === 0) {
    console.log("[mail] no mailbox configured, panel mail is off");
    return;
  }
  onTwoFactorChange(noticeTwoFactorChange);
  startOutboundWorker();
  startInboundSync();
  startMailScheduler();
  const missing = [
    ...(config.mailboxes.noreply ? [] : ["noreply (automatic mail)"]),
    ...(config.mailboxes.support ? [] : ["support (manual mail goes out from postmaster)"]),
    ...(config.unsubscribeSecret ? [] : ["EMAIL_UNSUBSCRIBE_SECRET (optional mails are not sent)"]),
  ];
  console.log(`[mail] on for ${mailboxes.map((mailbox) => mailbox.address).join(", ")}${missing.length ? `; missing: ${missing.join(", ")}` : ""}`);
}
