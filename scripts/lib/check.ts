/**
 * The check helper every test script shares: `check` records one named
 * condition, `finish` prints the summary and sets the exit code. A script
 * that calls neither `finish` nor `process.exit` ends with whatever exit code
 * it already had, so always end with `finish()`.
 *
 *   check('the shaman starts at full mana', mana === manaMax, `${mana} of ${manaMax}`)
 *   ...
 *   finish('shaman')   // "all shaman checks passed", or "3 shaman check(s) failed"
 */

/** Every failed check so far, as `name — detail`. */
export const failures: string[] = []

/** Prints `ok` or `FAIL` for one condition and remembers a failure for `finish`. */
export function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`ok  ${name}${detail ? `  — ${detail}` : ''}`)
    return
  }
  const message = detail ? `${name} — ${detail}` : name
  failures.push(message)
  console.error(`FAIL ${message}`)
}

/**
 * Prints how the checks went, and sets a non-zero exit code if any failed.
 * `what` names the suite in the summary line ("shaman", "AI", "gpu").
 */
export function finish(what: string): void {
  if (failures.length > 0) {
    console.error(`\n${failures.length} ${what} check(s) failed`)
    process.exitCode = 1
    return
  }
  console.log(`\nall ${what} checks passed`)
}
