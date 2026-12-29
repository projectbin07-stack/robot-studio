// How browser-smoke.mjs ends: 0 when everything held, 1 when the page is wrong, and 75
// (EX_TEMPFAIL) when the network failed while the page was loading from a remote site.
//
// A check of the live site depends on the network between the runner and the host. A
// resource that could not be fetched at all (Chrome logs "net::ERR_...") says nothing about
// the page, and usually breaks other checks with it, so the caller may run the check again.
// A resource the server answered with an error (a 404 is "the server responded with a status
// of 404", not net::ERR) is a fault of the site and stays a failure.

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
export const EXIT_NETWORK = 75;

const LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/;

/**
 * @param {string} pageUrl the page that was checked
 * @param {string[]} consoleErrors the console errors collected from it
 * @returns {boolean} whether one of them is a fetch that never reached a remote server
 */
export function networkFailed(pageUrl, consoleErrors) {
  if (LOCAL.test(pageUrl)) return false; // a local server that does not answer is a real fault
  return consoleErrors.some((e) =>
    /Failed to load resource: net::ERR_[A-Z_]+\s+https?:\/\//.test(e),
  );
}

/**
 * @param {string} pageUrl
 * @param {string[]} problems what the check found wrong
 * @param {string[]} consoleErrors
 * @returns {number}
 */
export function exitCodeFor(pageUrl, problems, consoleErrors) {
  if (problems.length === 0) return EXIT_OK;
  return networkFailed(pageUrl, consoleErrors) ? EXIT_NETWORK : EXIT_FAILED;
}
