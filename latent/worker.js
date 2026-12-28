// sanjusss <8220722+sanjusss@users.noreply.github.com>, 2026-12-29
// Run a single decode off the chat thread. Aladdin Free Public License v9.
import { renderLatent } from "./decoder.js";

self.onmessage = async ({ data }) => {
  try {
    const pixels = await renderLatent(data, (done, count) => self.postMessage({ done, count }));
    self.postMessage({ pixels }, [pixels.buffer]);
  } catch (error) {
    self.postMessage({ error: String(error.message || error) });
  }
};
self.postMessage({ ready: true });
