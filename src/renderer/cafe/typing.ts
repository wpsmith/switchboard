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

  // Collect text nodes and their parent elements for restoration
  const originalNodes: Array<{ parent: Node; node: Text; before: Node | null }> = [];
  const wrappedNodes: Array<{ span: HTMLSpanElement; original: string }> = [];

  function wrapTextNodes(el: Node): void {
    const children = Array.from(el.childNodes);
    for (const node of children) {
      if (node.nodeType === 3 && node.textContent?.trim()) {
        const span = document.createElement('span');
        span.setAttribute('aria-hidden', 'true');
        span.textContent = '';
        originalNodes.push({ parent: el, node: node as Text, before: node.nextSibling });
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

  // Add caret and skip hint
  const caret = document.createElement('span');
  caret.className = 'caret';
  caret.setAttribute('aria-hidden', 'true');
  target.appendChild(caret);

  const skip = document.createElement('span');
  skip.className = 'skip';
  skip.setAttribute('aria-hidden', 'true');
  skip.textContent = 'any key to skip';
  target.appendChild(skip);

  // Set aria-describedby on ALL choices (not just opt buttons)
  // CHOICES selector matches dialogue.ts:27 (can't import without circular dependency)
  const CHOICES = '.body .acts button:not(.tdbtn), .body .held button, button.bye';
  const choices = container.querySelectorAll<HTMLButtonElement>(CHOICES);
  const describedByBackup: Array<{ btn: HTMLButtonElement; oldValue: string | null }> = [];
  choices.forEach((btn) => {
    describedByBackup.push({ btn, oldValue: btn.getAttribute('aria-describedby') });
    const existing = btn.getAttribute('aria-describedby');
    btn.setAttribute('aria-describedby', existing ? `${existing} ${sr.id}` : sr.id);
  });

  let frame = 0;
  let stopped = false;
  let finished = false;
  const startTime = performance.now();

  function reveal(): void {
    if (stopped) return;

    const elapsed = performance.now() - startTime;
    const count = typedChars(elapsed, fullText.length, o);

    let pos = 0;
    for (const { span, original } of wrappedNodes) {
      const take = Math.min(original.length, Math.max(0, count - pos));
      if (span.textContent?.length !== take) {
        span.textContent = original.slice(0, take);
      }
      pos += original.length;
    }

    if (count >= fullText.length) {
      finish();
    } else {
      frame = requestAnimationFrame(reveal);
    }
  }

  function finish(): void {
    if (stopped || finished) return;
    stopped = true;
    finished = true;
    if (frame) cancelAnimationFrame(frame);
    container.removeEventListener('keydown', onKey, { capture: true });
    container.removeEventListener('keyup', onKeyUp, { capture: true });
    container.removeEventListener('click', onClick, { capture: true });

    // Unwrap: replace spans with text nodes to avoid nesting on reopen
    wrappedNodes.forEach(({ span }) => span.remove());
    originalNodes.forEach(({ parent, node, before }) => {
      parent.insertBefore(node, before);
    });
    caret.remove();
    skip.remove();

    // Remove .sr and restore aria-describedby
    sr.remove();
    describedByBackup.forEach(({ btn, oldValue }) => {
      if (oldValue === null) btn.removeAttribute('aria-describedby');
      else btn.setAttribute('aria-describedby', oldValue);
    });

    o.talking?.(false);
  }

  function cleanup(): void {
    if (stopped) return;
    stopped = true;
    if (frame) cancelAnimationFrame(frame);
    container.removeEventListener('keydown', onKey, { capture: true });
    container.removeEventListener('keyup', onKeyUp, { capture: true });
    container.removeEventListener('click', onClick, { capture: true });

    // Restore original text nodes
    wrappedNodes.forEach(({ span }) => span.remove());
    originalNodes.forEach(({ parent, node, before }) => {
      parent.insertBefore(node, before);
    });
    caret.remove();
    skip.remove();
    sr.remove();
    describedByBackup.forEach(({ btn, oldValue }) => {
      if (oldValue === null) btn.removeAttribute('aria-describedby');
      else btn.setAttribute('aria-describedby', oldValue);
    });

    if (!finished) o.talking?.(false);
  }

  const onKey = (e: Event) => {
    if (stopped) return;
    const ke = e as KeyboardEvent;
    const t = ke.target as HTMLElement;
    // Let Escape through (it closes the box), let modifier chords through, and let typing in text fields through
    if (ke.key === 'Escape' || ke.metaKey || ke.ctrlKey || ke.altKey || t.matches('textarea, input')) return;
    e.preventDefault();
    e.stopPropagation();
    finish();
  };

  const onKeyUp = (e: Event) => {
    if (stopped) return;
    const ke = e as KeyboardEvent;
    const t = ke.target as HTMLElement;
    if (ke.key === 'Escape' || ke.metaKey || ke.ctrlKey || ke.altKey || t.matches('textarea, input')) return;
    e.preventDefault();
    e.stopPropagation();
  };

  const onClick = (e: Event) => {
    if (stopped) return;
    e.preventDefault();
    e.stopPropagation();
    finish();
  };

  container.addEventListener('keydown', onKey, { capture: true });
  container.addEventListener('keyup', onKeyUp, { capture: true });
  container.addEventListener('click', onClick, { capture: true });

  o.talking?.(true);

  if (o.reduced) {
    finish();
  } else {
    frame = requestAnimationFrame(reveal);
  }

  return cleanup;
}
