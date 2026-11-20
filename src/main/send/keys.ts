// Key presses for answering menus (spike findings section 1).

/** A question-prompt or permission option is its digit alone, with no Enter: optionKeys(1) is ['2']. */
export function optionKeys(index: number): string[] {
  if (!Number.isInteger(index) || index < 0 || index > 8) throw new RangeError(`no single-digit key for option ${index}`);
  return [String(index + 1)];
}

/** Trust and held-message prompts have no numbers: Down presses from the default (first) option, then Enter. */
export function menuChoiceKeys(index: number): string[] {
  if (!Number.isInteger(index) || index < 0) throw new RangeError(`bad menu option ${index}`);
  return [...Array<string>(index).fill('Down'), 'Enter'];
}
