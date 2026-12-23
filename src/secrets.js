// Typed text is hidden from every result until the extension confirms the field is not sensitive.
// Errors raised while still looking for the field: nothing was typed, so there is nothing to protect.
const NOT_TYPED = new Set(['ELEMENT_NOT_FOUND', 'AMBIGUOUS_TARGET', 'ELEMENT_NOT_VISIBLE', 'ELEMENT_OBSTRUCTED', 'ELEMENT_DISABLED', 'ELEMENT_MOVING', 'ELEMENT_ERROR',
  'STALE_TARGET', 'TAB_NOT_OWNED', 'TAB_NOT_FOUND', 'DIALOG_OPEN', 'INVALID_ARGUMENT']);

// One outcome per typed text, for Secrets.hold. An unknown outcome keeps the text hidden.
export function typedOutcomes(args, result, error) {
  if (args.fields) return Object.keys(args.fields).map((key) => result?.fields?.[key]);
  if (!args.steps) return [error ? { error } : result];
  const stopped = result?.failed_index ?? result?.interrupted_index ?? Infinity;
  return args.steps.map((_, index) => index > stopped ? { skipped: true }
    : result?.results?.[index]?.result ?? (index === stopped && result.error ? { error: result.error } : undefined));
}

export class Secrets {
  #confirmed = new Set();
  #pending = new Map();

  // steps: [{ action, text, sensitive }]. Returns settle(outcomes): a step is released if it was skipped, failed before typing or its field is not sensitive.
  hold(steps) {
    const held = steps.map((step, index) => ({ index, text: step.text, sensitive: step.sensitive, typed: ['fill', 'type_text', 'autocomplete'].includes(step.action) }))
      .filter((item) => item.text && (item.sensitive || item.typed));
    for (const { text } of held) this.#pending.set(text, (this.#pending.get(text) || 0) + 1);
    return (results = []) => {
      for (const { index, text, sensitive } of held) {
        const outcome = results[index];
        const safe = outcome?.sensitive === false || outcome?.skipped || (outcome?.sensitive === undefined && NOT_TYPED.has(outcome?.error?.code));
        if (sensitive || !safe) this.#confirmed.add(text);
        const left = this.#pending.get(text) - 1;
        if (left) this.#pending.set(text, left); else this.#pending.delete(text);
      }
    };
  }

  redact(text) {
    const all = [...new Set([...this.#confirmed, ...this.#pending.keys()])].sort((a, b) => b.length - a.length);
    for (const secret of all) text = secret.length < 4 ? (text === secret ? '[redacted]' : text) : text.split(secret).join('[redacted]');
    return text;
  }
}
