// Dictionaries whose keys come from a file, a link or a robot.

/**
 * An empty dictionary. It has no prototype, so "constructor", "toString"
 * and "__proto__" are keys like any other: on a plain object the first two
 * read as functions before they are set, and the third cannot be set at
 * all. A joint or an argument may have any of these names.
 * @template T
 * @returns {Record<string, T>}
 */
export function dict() {
  return Object.create(null);
}
