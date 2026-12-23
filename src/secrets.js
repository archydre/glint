// Typed text is hidden from every result until the extension confirms the field is not sensitive.
export class Secrets {
  #confirmed = new Set();
  #pending = new Map();

  // steps: [{ action, text, sensitive }]. Returns settle(results), where results[i].sensitive === false releases step i.
  hold(steps) {
    const held = steps.map((step, index) => ({ index, text: step.text, sensitive: step.sensitive, typed: ['fill', 'type_text'].includes(step.action) }))
      .filter((item) => item.text && (item.sensitive || item.typed));
    for (const { text } of held) this.#pending.set(text, (this.#pending.get(text) || 0) + 1);
    return (results = []) => {
      for (const { index, text, sensitive } of held) {
        if (sensitive || results[index]?.sensitive !== false) this.#confirmed.add(text);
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
