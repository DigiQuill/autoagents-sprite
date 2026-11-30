/* Lucide icons kept as SVG geometry. lucide-static 0.468.0.
ISC License

Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
*/
const glyphs = {
  layers: '<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z" /> <path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12" /> <path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17" />',
  "play": '<polygon points="6 3 20 12 6 21 6 3" />',
  "pause": '<rect x="14" y="4" width="4" height="16" rx="1" /> <rect x="6" y="4" width="4" height="16" rx="1" />',
  "replay": '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /> <path d="M3 3v5h5" />',
  "next": '<polygon points="5 4 15 12 5 20 5 4" /> <line x1="19" x2="19" y1="5" y2="19" />',
  "previous": '<polygon points="19 20 9 12 19 4 19 20" /> <line x1="5" x2="5" y1="19" y2="5" />',
  "zoom-in": '<circle cx="11" cy="11" r="8" /> <line x1="21" x2="16.65" y1="21" y2="16.65" /> <line x1="11" x2="11" y1="8" y2="14" /> <line x1="8" x2="14" y1="11" y2="11" />',
  "zoom-out": '<circle cx="11" cy="11" r="8" /> <line x1="21" x2="16.65" y1="21" y2="16.65" /> <line x1="8" x2="14" y1="11" y2="11" />',
  "fit": '<path d="M3 7V5a2 2 0 0 1 2-2h2" /> <path d="M17 3h2a2 2 0 0 1 2 2v2" /> <path d="M21 17v2a2 2 0 0 1-2 2h-2" /> <path d="M7 21H5a2 2 0 0 1-2-2v-2" /> <path d="M7 12h10" />',
  "cube": '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" /> <path d="m3.3 7 8.7 5 8.7-5" /> <path d="M12 22V12" />',
  "top": '<rect width="18" height="18" x="3" y="3" rx="2" /> <path d="M3 9h18" /> <path d="M9 21V9" />',
  "front": '<rect width="18" height="18" x="3" y="3" rx="2" /> <path d="M3 9h18" />',
  "follow": '<path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9" /> <path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5" /> <circle cx="12" cy="12" r="2" /> <path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5" /> <path d="M19.1 4.9C23 8.8 23 15.1 19.1 19" />',
  "plus": '<path d="M5 12h14" /> <path d="M12 5v14" />',
  "send": '<path d="M7 7h10v10" /> <path d="M7 17 17 7" />',
  "send-arrow": '<path d="M12 19V5" /> <path d="m5 12 7-7 7 7" />',
  "mic": '<rect x="9" y="2" width="6" height="12" rx="3" /> <path d="M5 10v2a7 7 0 0 0 14 0v-2" /> <path d="M12 19v3" />',
  "stop": '<rect x="6" y="6" width="12" height="12" rx="3" />',
  "close": '<path d="M18 6 6 18" /> <path d="m6 6 12 12" />',
  "chevron": '<path d="m9 18 6-6-6-6" />',
  "chevron-down": '<path d="m6 9 6 6 6-6" />',
  "info": '<circle cx="12" cy="12" r="10" /> <path d="M12 16v-4" /> <path d="M12 8h.01" />',
  "activity": '<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2" />',
  "folder": '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2" />',
  "output": '<path d="M14 2v4a2 2 0 0 0 2 2h4" /> <path d="M4 7V4a2 2 0 0 1 2-2 2 2 0 0 0-2 2" /> <path d="M4.063 20.999a2 2 0 0 0 2 1L18 22a2 2 0 0 0 2-2V7l-5-5H6" /> <path d="m5 11-3 3" /> <path d="m5 17-3-3h10" />',
  "download": '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /> <polyline points="7 10 12 15 17 10" /> <line x1="12" x2="12" y1="15" y2="3" />',
  "external": '<path d="M7 7h10v10" /> <path d="M7 17 17 7" />',
  "expand": '<polyline points="15 3 21 3 21 9" /> <polyline points="9 21 3 21 3 15" /> <line x1="21" x2="14" y1="3" y2="10" /> <line x1="3" x2="10" y1="21" y2="14" />',
  "lock": '<circle cx="12" cy="16" r="1" /> <rect x="3" y="10" width="18" height="12" rx="2" /> <path d="M7 10V7a5 5 0 0 1 10 0v3" />',
  "eye": '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" /> <circle cx="12" cy="12" r="3" />',
  "eye-off": '<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" /> <path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" /> <path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" /> <path d="m2 2 20 20" />',
  "home": '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" /> <path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />',
  "studio": '<circle cx="12" cy="12" r="3" /> <circle cx="19" cy="5" r="2" /> <circle cx="5" cy="19" r="2" /> <path d="M10.4 21.9a10 10 0 0 0 9.941-15.416" /> <path d="M13.5 2.1a10 10 0 0 0-9.841 15.416" />',
  "review": '<rect width="8" height="4" x="8" y="2" rx="1" ry="1" /> <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" /> <path d="m9 14 2 2 4-4" />',
  "judges": '<path d="M18 21a8 8 0 0 0-16 0" /> <circle cx="10" cy="8" r="5" /> <path d="M22 20c0-3.37-2-6.5-4-8a5 5 0 0 0-.45-8.3" />',
  "check": '<path d="M20 6 9 17l-5-5" />',
  "refresh": '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" /> <path d="M21 3v5h-5" /> <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" /> <path d="M8 16H3v5" />',
  "filter": '<path d="M3 6h18" /> <path d="M7 12h10" /> <path d="M10 18h4" />',
  "link": '<path d="M9 17H7A5 5 0 0 1 7 7h2" /> <path d="M15 7h2a5 5 0 1 1 0 10h-2" /> <line x1="8" x2="16" y1="12" y2="12" />',
  "file": '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" /> <path d="M14 2v4a2 2 0 0 0 2 2h4" /> <path d="M10 9H8" /> <path d="M16 13H8" /> <path d="M16 17H8" />',
  "arrow-right": '<path d="M5 12h14" /> <path d="m12 5 7 7-7 7" />',
  "shield": '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" /> <path d="m9 12 2 2 4-4" />',
  "help": '<circle cx="12" cy="12" r="10" /> <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" /> <path d="M12 17h.01" />',
  "paperclip": '<path d="M13.234 20.252 21 12.3" /> <path d="m16 6-8.414 8.586a2 2 0 0 0 0 2.828 2 2 0 0 0 2.828 0l8.414-8.586a4 4 0 0 0 0-5.656 4 4 0 0 0-5.656 0l-8.415 8.585a6 6 0 1 0 8.486 8.486" />',
  "history": '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /> <path d="M3 3v5h5" /> <path d="M12 7v5l4 2" />',
  "menu": '<circle cx="12" cy="12" r="1" /> <circle cx="19" cy="12" r="1" /> <circle cx="5" cy="12" r="1" />',
  "verified": '<path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z" /> <path d="m9 12 2 2 4-4" />',
  "settings": '<path d="M20 7h-9" /> <path d="M14 17H5" /> <circle cx="17" cy="17" r="3" /> <circle cx="7" cy="7" r="3" />',
  "globe": '<circle cx="12" cy="12" r="10" /> <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" /> <path d="M2 12h20" />',
  "list": '<path d="M3 12h.01" /> <path d="M3 18h.01" /> <path d="M3 6h.01" /> <path d="M8 12h13" /> <path d="M8 18h13" /> <path d="M8 6h13" />',
  "panel": '<rect width="18" height="18" x="3" y="3" rx="2" /> <path d="M3 15h12" /> <path d="M15 3v18" />',
  "brand": '<line x1="12" x2="12" y1="20" y2="10" /> <line x1="18" x2="18" y1="20" y2="4" /> <line x1="6" x2="6" y1="20" y2="16" />',
  "arrow-down": '<path d="M12 5v14" /> <path d="m19 12-7 7-7-7" />',
  "chevron-left": '<path d="m15 18-6-6 6-6" />',
  "clock": '<circle cx="12" cy="12" r="10" /> <polyline points="12 6 12 12 16 14" />',
  "connector": '<path d="M12 22v-5" /> <path d="M9 8V2" /> <path d="M15 8V2" /> <path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" />',
  "all": '<rect width="7" height="7" x="3" y="3" rx="1" /> <rect width="7" height="7" x="14" y="3" rx="1" /> <rect width="7" height="7" x="14" y="14" rx="1" /> <rect width="7" height="7" x="3" y="14" rx="1" />',
  "sparkles": '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" /> <path d="M20 3v4" /> <path d="M22 5h-4" /> <path d="M4 17v2" /> <path d="M5 18H3" />',
  "collapse": '<polyline points="4 14 10 14 10 20" /> <polyline points="20 10 14 10 14 4" /> <line x1="14" x2="21" y1="10" y2="3" /> <line x1="3" x2="10" y1="21" y2="14" />',
  "crosshair": '<circle cx="12" cy="12" r="10" /> <line x1="22" x2="18" y1="12" y2="12" /> <line x1="6" x2="2" y1="12" y2="12" /> <line x1="12" x2="12" y1="6" y2="2" /> <line x1="12" x2="12" y1="22" y2="18" />',
  "target": '<circle cx="12" cy="12" r="10" /> <circle cx="12" cy="12" r="6" /> <circle cx="12" cy="12" r="2" />',
  "search": '<circle cx="11" cy="11" r="8" /> <path d="m21 21-4.3-4.3" />',
};

const svgNamespace = 'http://www.w3.org/2000/svg';
const renderedIcons = new WeakMap();

function drawIcon(control) {
  const name = control.dataset.icon;
  if (!Object.hasOwn(glyphs, name) || renderedIcons.get(control) === name) return;
  let svg = control.querySelector(':scope > [data-axis-glyph]');
  if (!svg) {
    svg = document.createElementNS(svgNamespace, 'svg');
    svg.setAttribute('class', 'axis-glyph');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('data-axis-glyph', '');
    control.prepend(svg);
  }
  svg.innerHTML = glyphs[name];
  control.setAttribute('data-icon-ready', '');
  renderedIcons.set(control, name);
}

function drawIcons(root) {
  if (root instanceof Element && root.hasAttribute('data-icon')) drawIcon(root);
  root.querySelectorAll?.('[data-icon]').forEach(drawIcon);
}

drawIcons(document);

const tooltip = document.createElement('div');
tooltip.className = 'axis-tooltip';
tooltip.setAttribute('aria-hidden', 'true');
tooltip.hidden = true;
const canPopover = typeof tooltip.showPopover === 'function';
if (canPopover) tooltip.setAttribute('popover', 'manual');

let queuedTip;
let shownTip;
let timer = 0;

function hideTip() {
  clearTimeout(timer);
  queuedTip = shownTip = undefined;
  if (canPopover && tooltip.matches(':popover-open')) tooltip.hidePopover();
  tooltip.hidden = true;
}

function showTip(target) {
  if (!target.isConnected || !target.getClientRects().length) return;
  const name = target.dataset.tip || target.getAttribute('aria-label') || target.title || target.textContent.trim();
  if (!name) return;
  if (target.title && target.hasAttribute('aria-label')) target.removeAttribute('title');
  const layer = target.closest('dialog[open]') ?? document.body;
  if (tooltip.parentElement !== layer) layer.append(tooltip);
  tooltip.textContent = name;
  tooltip.hidden = false;
  if (canPopover && !tooltip.matches(':popover-open')) tooltip.showPopover();
  const anchor = target.getBoundingClientRect();
  const width = tooltip.offsetWidth;
  const height = tooltip.offsetHeight;
  const gutter = 9;
  const left = Math.max(gutter, Math.min(window.innerWidth - width - gutter, anchor.left + (anchor.width - width) / 2));
  const above = anchor.top - height - gutter;
  const top = above >= gutter ? above : Math.min(window.innerHeight - height - gutter, anchor.bottom + gutter);
  tooltip.style.transform = `translate3d(${Math.round(left)}px, ${Math.max(gutter, Math.round(top))}px, 0)`;
  shownTip = target;
}

function startTip(target, delay) {
  if (!target || target === queuedTip || target === shownTip) return;
  hideTip();
  queuedTip = target;
  timer = setTimeout(() => {
    queuedTip = undefined;
    showTip(target);
  }, delay);
}

const tipFor = (target) => target instanceof Element ? target.closest('[data-tip]') : undefined;
document.addEventListener('pointerover', (event) => {
  if (event.pointerType === 'mouse' || event.pointerType === 'pen') startTip(tipFor(event.target), 310);
});
document.addEventListener('pointerout', (event) => {
  const target = tipFor(event.target);
  if (target && (target === queuedTip || target === shownTip) &&
      (!(event.relatedTarget instanceof Node) || !target.contains(event.relatedTarget))) hideTip();
});
document.addEventListener('focusin', (event) => {
  const target = tipFor(event.target);
  if (target?.matches(':focus-visible')) startTip(target, 0);
});
document.addEventListener('focusout', (event) => {
  const target = tipFor(event.target);
  if (target && (target === shownTip || target === queuedTip)) hideTip();
});
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') hideTip(); });
document.addEventListener('pointerdown', hideTip);
window.addEventListener('scroll', hideTip, { capture: true, passive: true });
window.addEventListener('resize', hideTip, { passive: true });

new MutationObserver((records) => {
  for (const record of records) {
    if (record.attributeName === 'data-icon') drawIcon(record.target);
    if (record.attributeName === 'aria-label' && record.target === shownTip) showTip(shownTip);
    for (const node of record.addedNodes) if (node instanceof Element) drawIcons(node);
  }
  if (shownTip && !shownTip.isConnected) hideTip();
}).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-icon', 'aria-label'] });

const passwordToggle = document.querySelector('[data-password-toggle]');
const passwordField = document.getElementById('password');
if (passwordToggle && passwordField instanceof HTMLInputElement) {
  passwordToggle.hidden = false;
  passwordToggle.addEventListener('click', () => {
    const showing = passwordField.type === 'text';
    passwordField.type = showing ? 'password' : 'text';
    passwordToggle.dataset.icon = showing ? 'eye' : 'eye-off';
    passwordToggle.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
  });
}
