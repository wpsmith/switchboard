// Typing reveal for dialogue text: 40 characters/second, whole after 4s or under reduced motion.

export function typedChars(ms: number, total: number, o: { reduced: boolean }): number {
  if (o.reduced || ms >= 4000) return total;
  return Math.min(total, Math.floor((ms / 1000) * 40));
}

let srId = 0;

export function revealText(
  container: Element,
  selector: string,
  o: { reduced: boolean; talking?: (on: boolean) => void }
): () => void {
  const target = container.querySelector(selector);
  if (!target) return () => {};

  // Collect text nodes and wrap them in aria-hidden spans for typing
  const wrappedNodes: Array<{ span: HTMLSpanElement; original: string }> = [];
  function wrapTextNodes(el: Node): void {
    const children = Array.from(el.childNodes);
    for (const node of children) {
      if (node.nodeType === 3 && node.textContent?.trim()) {
        const span = document.createElement('span');
        span.setAttribute('aria-hidden', 'true');
        span.textContent = '';
        wrappedNodes.push({ span, original: node.textContent });
        node.replaceWith(span);
      } else if (node.nodeType === 1) {
        wrapTextNodes(node);
      }
    }
  }
  wrapTextNodes(target);

  if (wrappedNodes.length === 0) return () => {};

  const fullText = wrappedNodes.map((n) => n.original).join('');

  // Add visually-hidden full text for screen readers as a sibling
  const sr = document.createElement('span');
  sr.className = 'sr';
  sr.id = `dlg-sr-${++srId}`;
  sr.textContent = fullText;
  target.parentElement!.insertBefore(sr, target);

  const choices = container.querySelectorAll('button[data-h="opt"]');
  choices.forEach((btn) => {
    const existing = btn.getAttribute('aria-describedby');
    btn.setAttribute('aria-describedby', existing ? `${existing} ${sr.id}` : sr.id);
  });

  let frame = 0;
  let stopped = false;
  const startTime = performance.now();

  function reveal(): void {
    if (stopped) return;

    const elapsed = performance.now() - startTime;
    const count = typedChars(elapsed, fullText.length, o);

    let pos = 0;
    for (const { span, original } of wrappedNodes) {
      const take = Math.min(original.length, Math.max(0, count - pos));
      span.textContent = original.slice(0, take);
      pos += original.length;
    }

    if (count >= fullText.length) {
      finish();
    } else {
      frame = requestAnimationFrame(reveal);
    }
  }

  function finish(): void {
    if (stopped) return;
    stopped = true;
    if (frame) cancelAnimationFrame(frame);
    container.removeEventListener('keydown', onKey, { capture: true });
    container.removeEventListener('click', onKey, { capture: true });
    wrappedNodes.forEach(({ span, original }) => {
      span.textContent = original;
      span.removeAttribute('aria-hidden');
    });
    o.talking?.(false);
  }

  function skip(): void {
    finish();
  }

  const onKey = (e: Event) => {
    if (stopped) return;
    e.stopPropagation();
    skip();
  };

  container.addEventListener('keydown', onKey, { capture: true });
  container.addEventListener('click', onKey, { capture: true });

  o.talking?.(true);

  if (o.reduced) {
    finish();
  } else {
    frame = requestAnimationFrame(reveal);
  }

  return () => {
    stopped = true;
    if (frame) cancelAnimationFrame(frame);
    container.removeEventListener('keydown', onKey, { capture: true });
    container.removeEventListener('click', onKey, { capture: true });
  };
}
