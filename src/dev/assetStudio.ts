/**
 * ══════════════════════════════════════════════════════════════════
 * DEV TOOL: Asset Studio (?sounds / ?assets)
 * ══════════════════════════════════════════════════════════════════
 * A tabbed shell over the two asset workflows:
 *   · Sounds   — the existing Sound Studio (dev/soundStudio.ts), untouched.
 *   · Textures — per-surface color/normal/roughness maps + HDRI, with a live
 *                game preview (dev/texturesPanel.ts).
 *
 * Route: `?sounds` opens it on the Sounds tab; `?assets` is a cheap alias that
 * opens it on the Textures tab. The Sounds panel builds eagerly (cheap); the
 * Textures panel boots its WebGL preview lazily on first activation.
 *
 * DEV-ONLY — the whole activation in main.ts sits behind `import.meta.env.DEV`.
 */
import '../ui/styles.css';
import { startSoundStudio } from './soundStudio';
import { startTexturesPanel, type TexturesPanel } from './texturesPanel';

type Tab = 'sounds' | 'textures';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text) e.textContent = text;
  return e;
}

export function startAssetStudio(initialTab: Tab = 'sounds'): void {
  const root = el('div', 'as-root');

  const tabBar = el('div', 'as-tabs');
  const soundsBtn = el('button', 'as-tab', 'Sounds');
  const texturesBtn = el('button', 'as-tab', 'Textures');
  tabBar.append(soundsBtn, texturesBtn);

  const body = el('div', 'as-body');
  const soundsPanel = el('div', 'as-panel');
  const texturesPanel = el('div', 'as-panel');
  body.append(soundsPanel, texturesPanel);

  root.append(tabBar, body);
  document.body.appendChild(root);

  // Sounds tab — eager (cheap, no WebGL).
  startSoundStudio(soundsPanel);

  // Textures tab — booted lazily (its preview is a second WebGL context).
  let texturesInst: TexturesPanel | null = null;

  function activate(tab: Tab): void {
    soundsBtn.classList.toggle('active', tab === 'sounds');
    texturesBtn.classList.toggle('active', tab === 'textures');
    soundsPanel.style.display = tab === 'sounds' ? '' : 'none';
    texturesPanel.style.display = tab === 'textures' ? '' : 'none';
    // Boot the textures preview only once the panel is visible + sized.
    if (tab === 'textures' && !texturesInst) texturesInst = startTexturesPanel(texturesPanel);
  }

  soundsBtn.addEventListener('click', () => activate('sounds'));
  texturesBtn.addEventListener('click', () => activate('textures'));
  activate(initialTab);

  (window as unknown as Record<string, unknown>).__assetStudio = {
    activate: (tab: Tab) => activate(tab),
    currentTab: () => (texturesPanel.style.display === 'none' ? 'sounds' : 'textures'),
  };
}
