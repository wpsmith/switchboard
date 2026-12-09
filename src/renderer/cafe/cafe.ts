// The Café entry: mount and unmount (plan Task T1.6 placeholder, T1.7 implementation).

let mounted = false;

/** Mounts the Café into `root`, painting `.cafe-map` once per visit. */
export function mountCafe(root: HTMLElement): void {
  if (mounted) return;
  mounted = true;
  const pane = root.querySelector('.hpane');
  if (!pane) return;
  const map = document.createElement('div');
  map.className = 'cafe-map';
  map.tabIndex = 0;
  map.setAttribute('role', 'application');
  // Ensure visibility for tests
  map.style.minHeight = '100px';
  map.style.minWidth = '100px';
  pane.textContent = ''; // Clear "Opening the café..."
  pane.appendChild(map);
}

/** Unmounts the Café. */
export function unmountCafe(): void {
  mounted = false;
}
