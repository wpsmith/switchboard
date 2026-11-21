// `when` expressions (spec 5.3): context keys with &&, ||, ! and ( ). No comparisons.

/** True for an empty or undefined expression; false for a malformed one. An unknown key is false. */
export function evalWhen(expr: string | undefined, ctx: Record<string, boolean>): boolean {
  if (!expr?.trim()) return true;
  const toks = expr.match(/&&|\|\||[!()]|[\w.-]+|\S/g) ?? [];
  let i = 0;
  const bad = (): never => {
    throw new SyntaxError(expr);
  };
  // Both sides are always parsed, so a malformed right side is caught even when the left decides.
  const or = (): boolean => {
    let v = and();
    while (toks[i] === '||') {
      i++;
      v = and() || v;
    }
    return v;
  };
  const and = (): boolean => {
    let v = not();
    while (toks[i] === '&&') {
      i++;
      v = not() && v;
    }
    return v;
  };
  const not = (): boolean => (toks[i] === '!' ? (i++, !not()) : primary());
  const primary = (): boolean => {
    const t = toks[i++];
    if (t === '(') {
      const v = or();
      if (toks[i++] !== ')') bad();
      return v;
    }
    if (t === undefined || !/^[\w.-]+$/.test(t)) bad();
    return ctx[t] === true;
  };
  try {
    const v = or();
    return i === toks.length && v;
  } catch {
    return false;
  }
}
