// Text for a terminal. The command line shows names from a model, a
// recording or a folder as they are, and a terminal obeys what it is shown:
// an escape sequence in a link's name or in a recording's summary can clear
// the screen, change the window's title and, in some terminals, more. What
// is written to a terminal has its control characters shown, not sent.
// What is written to a file or a pipe is left as it is.

/**
 * Characters a terminal acts on: the C0 controls except tab and line feed
 * (a carriage return in front of a line feed stays), DEL, the C1 controls
 * (U+009B opens a sequence like ESC [ does), and the characters that change
 * the order text is shown in (U+202A to U+202E, U+2066 to U+2069), which can
 * make a name read as another.
 */
const ACTED_ON =
  /\r(?!\n)|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

/**
 * The text with every such character written out: "\x1b" for ESC, "\u202e"
 * for a right-to-left override.
 * @param {string} text
 * @returns {string}
 */
export function printable(text) {
  return text.replace(ACTED_ON, (c) => {
    const code = c.charCodeAt(0);
    return code < 0x100
      ? `\\x${code.toString(16).padStart(2, "0")}`
      : `\\u${code.toString(16).padStart(4, "0")}`;
  });
}
