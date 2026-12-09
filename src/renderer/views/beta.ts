// The Beta screen: The Café switch and its group (scene, sounds, archived count, your character slot, and About the
// art). The group shows only when the switch is on. Your character (phase 2) loads the cast lazily while visible.
import { esc } from '../format';
import { registerView, snapshot, type View } from '../router';
import type { DeepPartial, Settings } from '../../shared/types';

let last: { root: HTMLElement; v: View & { kind: 'beta' } } | null = null;
let creditsOpen = false;

export function renderBeta(root: HTMLElement, v: View & { kind: 'beta' }): void {
  last = { root, v };
  const beta = snapshot().settings.beta ?? {};
  const on = beta.cafe === true;
  const fresh = !root.querySelector('.bset');

  root.innerHTML = `<div class="head"><div class="ttl"><span class="name">Beta</span></div></div>
  <div class="bset">
    <div class="srow"><div><h4>The Café</h4>
        <p class="hint">A playful fourth view: a little 3D game where your agents are characters in a coffeehouse. ⌘4 opens it.</p></div>
      <span class="switch"><input type="checkbox" name="cafe" role="switch" aria-label="The Café" ${on ? 'checked' : ''}></span></div>
    <span class="pill late" aria-hidden="true">Beta</span>
    <p class="hint">Beta features may change or go away.</p>
    <div class="beta-cafe" ${on ? '' : 'hidden'}>
      <p><b>Scene:</b> Corner Café</p>
      <div class="srow"><div><h4>Sounds</h4>
          <p class="hint">The door, the line, thank-yous and dialogue.</p></div>
        <span class="switch"><input type="checkbox" name="cafeSounds" role="switch" aria-label="Sounds" ${beta.cafeSounds !== false ? 'checked' : ''}></span></div>
      <div><h4>Archived agents outside</h4>
        <p class="hint">The most recently archived stand outside the window. 0 hides them.</p>
        <input type="number" name="cafeArchivedShown" aria-label="Archived agents outside" min="0" max="10" value="${beta.cafeArchivedShown ?? 5}"></div>
      <div data-slot="character"></div>
      <details ${creditsOpen ? 'open' : ''}><summary role="button" aria-label="About the art">About the art</summary>
        <section aria-label="About the art" class="credits">${renderCredits()}</section></details>
    </div>
  </div>`;

  if (fresh || !root.dataset.listening) {
    root.addEventListener('change', handleChange);
    root.addEventListener('input', handleInput);
    root.addEventListener('click', handleClick);
    root.dataset.listening = 'true';
  }
}

function renderCredits(): string {
  return `<div><p><a href="https://kenney.nl/assets/mini-characters" target="_blank" rel="noopener noreferrer">Mini Characters (2.0)</a> by Kenney (CC0-1.0)</p></div>
  <div><p><a href="https://kenney.nl/assets/furniture-kit" target="_blank" rel="noopener noreferrer">Furniture Kit (2.0)</a> by Kenney (CC0-1.0)</p></div>
  <div><p>Switchboard Café Sounds by Switchboard (CC0-1.0)</p></div>`;
}

function handleChange(e: Event): void {
  const t = e.target;
  if (!(t instanceof HTMLInputElement)) return;

  if (t.name === 'cafe') {
    save({ beta: { cafe: t.checked } });
  } else if (t.name === 'cafeSounds') {
    save({ beta: { cafeSounds: t.checked } });
  }
}

function handleInput(e: Event): void {
  const t = e.target;
  if (!(t instanceof HTMLInputElement)) return;

  if (t.name === 'cafeArchivedShown') {
    const n = parseInt(t.value, 10);
    if (!isNaN(n) && n >= 0 && n <= 10) {
      save({ beta: { cafeArchivedShown: n } });
    }
  }
}

function handleClick(e: Event): void {
  const t = e.target;
  if (t instanceof HTMLElement && t.closest('details summary')) {
    creditsOpen = !creditsOpen;
  }
}

registerView('beta', (root, v) => renderBeta(root, v as View & { kind: 'beta' }));

const redraw = () => last && renderBeta(last.root, last.v);
const save = (s: DeepPartial<Settings>) =>
  void window.inbox.updateSettings(s).catch((e: unknown) => {
    console.error(e);
    if (last?.root.querySelector('.bset')) redraw();
  });
