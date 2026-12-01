// Separate from the Facebook controller; no form values are entered until the side panel sends apply.
import { createSocialController, isSocialRequest, type SocialReply } from "./social-controller.ts";

const controller = createSocialController({ document, location });
chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse: (reply: SocialReply) => void) => {
  if (!isSocialRequest(message)) return undefined;
  void controller.handle(message).then(sendResponse, () => {
    sendResponse({ ok: false, url: location.href, code: "error", message: "Page Push could not process this screen. Inspect it before trying again." });
  });
  return true;
});
