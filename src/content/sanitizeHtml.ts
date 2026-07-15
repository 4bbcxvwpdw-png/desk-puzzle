/**
 * Tiny HTML whitelist sanitizer for bubble content (title/text).
 *
 * Puzzle authors may use a handful of inline formatting tags in a clue's
 * bubble title/text — bold, italics, underline, line breaks. Everything else
 * is stripped: disallowed tags are unwrapped (their TEXT is kept), and a few
 * dangerous elements (script/style/etc.) are dropped whole. All attributes are
 * removed, so no `onclick`, `style`, `href`, or `src` survives.
 *
 * It is DOMParser-based — the untrusted string is parsed into an inert
 * document (never assigned to a live element's innerHTML), walked, and
 * re-serialized from the whitelist only. That means the input is never
 * executed while being cleaned.
 *
 * Used by BOTH the in-game info bubble (ui/infoBubble.ts) and the dev
 * bubble-edit layer, so formatting looks identical in authoring and play.
 */

/** Inline tags we keep (re-emitted lowercase, attribute-free). */
const ALLOWED = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'BR', 'P', 'SPAN']);
/** Elements dropped WITH their content (never keep their text). */
const DROP_WHOLE = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'IFRAME', 'OBJECT', 'EMBED', 'TEMPLATE']);

function escapeText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function serialize(node: Node): string {
  let out = '';
  node.childNodes.forEach((child) => {
    if (child.nodeType === Node.TEXT_NODE) {
      out += escapeText(child.textContent ?? '');
      return;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) return;
    const elc = child as Element;
    const tag = elc.tagName;
    if (DROP_WHOLE.has(tag)) return; // drop the element AND its content
    if (tag === 'BR') {
      out += '<br>';
      return;
    }
    if (ALLOWED.has(tag)) {
      const lower = tag.toLowerCase();
      out += `<${lower}>${serialize(elc)}</${lower}>`;
    } else {
      // Unknown/blocked tag → unwrap: drop the tag, keep its (cleaned) children.
      out += serialize(elc);
    }
  });
  return out;
}

/** Return `html` reduced to the whitelisted inline tags, attribute-free. */
export function sanitizeHtml(html: string): string {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return serialize(doc.body);
}

/**
 * Convert raw newlines to `<br>` at RENDER time (data keeps `\n`). Only `\n`
 * is converted, so any `<br>` already present (e.g. from the contenteditable
 * edit layer) is left untouched — no double line breaks.
 */
export function withBreaks(text: string): string {
  return text.replace(/\r\n|\r|\n/g, '<br>');
}
