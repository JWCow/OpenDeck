/**
 * Interactive spotlight tutorial / step-by-step walkthrough (zero-dependency, file:// safe).
 * Attaches Deck.startTutorial, Deck.closeTutorial, Deck.isTutorialOpen, Deck.isTutorialSeen, Deck.TUTORIAL_STEPS.
 */
(() => {
  'use strict';

  const Deck = window.Deck;
  if (!Deck) return;

  const SEEN_KEY = 'opendeck_tutorial_seen';
  const VIEWPORT_PAD = 8;

  const TUTORIAL_STEPS = Object.freeze([
    {
      id: 'connect',
      targetSelector: '#conn-pill',
      fallbackSelector: '#top-bar',
      title: '1. Connect to OBS WebSocket',
      body: 'Click the connection pill to enter your OBS WebSocket host, port, and password. OpenDeck connects locally over WebSocket v5 with zero cloud backend.',
    },
    {
      id: 'edit-mode',
      targetSelector: '#btn-edit',
      fallbackSelector: '#top-bar',
      title: '2. Edit Mode & Command Palette',
      body: 'Toggle Edit Mode to configure pads, drag-swap slots, or open the Command Palette to drop OBS actions, Timed Macros, and custom icons onto your grid.',
    },
    {
      id: 'pages-grid',
      targetSelector: '#btn-deck-cfg',
      fallbackSelector: '#deck-bar',
      title: '3. Pages & Grid Settings',
      body: 'Switch between Pages in the Page bar, add or manage Pages, resize your grid (up to 12×12), or link a Page to auto-switch with an OBS scene.',
    },
    {
      id: 'settings-menu',
      targetSelector: '#btn-more',
      fallbackSelector: '#top-bar',
      title: '4. Open the Settings Menu',
      body: 'Click Settings to access OBS tools, Display & Toolbar controls, Safety & Backups, Deck Layouts, and Desktop App options. Let\u2019s open it and tour each section.',
    },
    {
      id: 'settings-obs',
      openMoreMenu: true,
      targetSelector: '#menu-group-obs',
      fallbackSelector: '#more-menu',
      title: '5. Settings: OBS Studio & Auto-Import',
      body: 'Open Connection settings, Sync with OBS, run Auto-Import Pages (100% read-only) to build Pages from your OBS scenes, or launch Phone Deck (QR).',
    },
    {
      id: 'settings-display',
      openMoreMenu: true,
      targetSelector: '#menu-group-display',
      fallbackSelector: '#more-menu',
      title: '6. Settings: Display & Toolbar',
      body: 'Adjust Text Size (A-/A+), switch Dark/Light theme, show or hide the toolbar PANIC button, toggle Keep Screen Awake & Haptic Feedback, or enter Clean View.',
    },
    {
      id: 'settings-safety',
      openMoreMenu: true,
      targetSelector: '#menu-group-safety',
      fallbackSelector: '#more-menu',
      title: '7. Settings: Safety & Backups',
      body: 'Run an immediate PANIC Reset to abort active Timed Macros & Auto-Off timers, configure custom PANIC steps, or restore automatic Layout Snapshots.',
    },
    {
      id: 'settings-layouts',
      openMoreMenu: true,
      targetSelector: '#menu-group-layouts',
      fallbackSelector: '#more-menu',
      title: '8. Settings: Deck Layouts',
      body: 'Search or bulk-manage Pages, Export your Deck JSON (passwords are never exported), Import a full Deck, append Pages with Import Pages, or Import from Link.',
    },
    {
      id: 'phone-clean',
      targetSelector: '#btn-phone-top',
      fallbackSelector: '#btn-clean-top',
      title: '9. Phone Deck & Clean View',
      body: 'Use the quick toolbar buttons anytime to launch Phone Deck (QR) over Wi-Fi or toggle Clean View for compact OBS Custom Browser Docks.',
    },
    {
      id: 'panic-desktop',
      targetSelector: '#btn-panic',
      fallbackSelector: '#top-bar',
      title: '10. Toolbar PANIC & Desktop App',
      body: 'Hit PANIC anytime to abort active macros and run your safety reset. In the Desktop App, Settings also adds Always on Top, OBS port re-detect, and update checks.',
    },
  ]);

  let currentStep = 0;
  let open = false;
  let tutorialOpenedMenu = false;
  let previousFocus = null;
  let overlayEl = null;
  let spotlightEl = null;
  let cardEl = null;
  let countEl = null;
  let titleEl = null;
  let bodyEl = null;
  let backBtn = null;
  let nextBtn = null;
  let skipBtn = null;
  let closeBtn = null;

  function isCleanView() {
    return document.documentElement.dataset.clean === '1';
  }

  function isTutorialSeen() {
    try {
      return localStorage.getItem(SEEN_KEY) === '1';
    } catch {
      return false;
    }
  }

  function markTutorialSeen() {
    try {
      localStorage.setItem(SEEN_KEY, '1');
    } catch {}
    Deck.updateGuidanceBanner?.();
  }

  function isElementVisible(el) {
    if (!el || el.hidden) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function resolveTarget(step) {
    if (!step) return null;
    const primary = step.targetSelector ? document.querySelector(step.targetSelector) : null;
    if (isElementVisible(primary)) return primary;
    const fallback = step.fallbackSelector ? document.querySelector(step.fallbackSelector) : null;
    if (isElementVisible(fallback)) return fallback;
    return null;
  }

  function ensureOverlay() {
    if (overlayEl) return;

    overlayEl = document.createElement('div');
    overlayEl.id = 'tutorial-overlay';
    overlayEl.className = 'tutorial-overlay';
    overlayEl.hidden = true;

    overlayEl.innerHTML = [
      '<div id="tutorial-spotlight" class="tutorial-spotlight" aria-hidden="true"></div>',
      '<div id="tutorial-card" class="tutorial-card" role="dialog" aria-modal="true" aria-labelledby="tutorial-title" aria-describedby="tutorial-body" tabindex="-1">',
      '  <div class="tutorial-head">',
      '    <span id="tutorial-step-count" class="tutorial-step-count"></span>',
      '    <button id="tutorial-close" type="button" class="btn sm icon-btn tutorial-close" aria-label="Close tutorial" title="Close (Esc)">✕</button>',
      '  </div>',
      '  <h3 id="tutorial-title" class="tutorial-title"></h3>',
      '  <p id="tutorial-body" class="tutorial-body"></p>',
      '  <div class="tutorial-actions">',
      '    <button id="tutorial-skip" type="button" class="btn sm tutorial-btn">Skip</button>',
      '    <div class="spacer"></div>',
      '    <button id="tutorial-back" type="button" class="btn sm tutorial-btn">Back</button>',
      '    <button id="tutorial-next" type="button" class="btn sm on tutorial-btn">Next</button>',
      '  </div>',
      '</div>',
    ].join('');

    document.body.appendChild(overlayEl);

    spotlightEl = overlayEl.querySelector('#tutorial-spotlight');
    cardEl = overlayEl.querySelector('#tutorial-card');
    countEl = overlayEl.querySelector('#tutorial-step-count');
    titleEl = overlayEl.querySelector('#tutorial-title');
    bodyEl = overlayEl.querySelector('#tutorial-body');
    backBtn = overlayEl.querySelector('#tutorial-back');
    nextBtn = overlayEl.querySelector('#tutorial-next');
    skipBtn = overlayEl.querySelector('#tutorial-skip');
    closeBtn = overlayEl.querySelector('#tutorial-close');

    overlayEl.addEventListener('click', (e) => {
      if (e.target === overlayEl) closeTutorial({ markSeen: true });
    });
    closeBtn.addEventListener('click', () => closeTutorial({ markSeen: true }));
    skipBtn.addEventListener('click', () => closeTutorial({ markSeen: true }));
    backBtn.addEventListener('click', () => prevStep());
    nextBtn.addEventListener('click', () => nextStep());
  }

  function positionTutorial() {
    if (!open || !overlayEl || !cardEl || !spotlightEl) return;
    const step = TUTORIAL_STEPS[currentStep];
    const target = resolveTarget(step);
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const menuEl = document.getElementById('more-menu');
    const inMenu = Boolean(menuEl && !menuEl.hidden && target && menuEl.contains(target));

    let targetRect = null;
    if (target) {
      if (inMenu) {
        try {
          target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        } catch {}
      }
      let r = target.getBoundingClientRect();
      if (inMenu) {
        const mr = menuEl.getBoundingClientRect();
        const clippedTop = Math.max(r.top, mr.top);
        const clippedBottom = Math.min(r.bottom, mr.bottom);
        const clippedLeft = Math.max(r.left, mr.left);
        const clippedRight = Math.min(r.right, mr.right);
        if (clippedBottom > clippedTop && clippedRight > clippedLeft) {
          r = { left: clippedLeft, top: clippedTop, right: clippedRight, bottom: clippedBottom };
        }
      }
      const pad = 4;
      const left = Math.max(2, r.left - pad);
      const top = Math.max(2, r.top - pad);
      const right = Math.min(vw - 2, r.right + pad);
      const bottom = Math.min(vh - 2, r.bottom + pad);
      const width = Math.max(0, right - left);
      const height = Math.max(0, bottom - top);
      spotlightEl.hidden = false;
      spotlightEl.style.left = `${Math.round(left)}px`;
      spotlightEl.style.top = `${Math.round(top)}px`;
      spotlightEl.style.width = `${Math.round(width)}px`;
      spotlightEl.style.height = `${Math.round(height)}px`;
      targetRect = { left, top, right, bottom, width, height };
    } else {
      spotlightEl.hidden = true;
    }

    // Reset max-width & measure card for clamping
    cardEl.style.left = '0px';
    cardEl.style.top = '0px';
    const cardRect = cardEl.getBoundingClientRect();
    const cw = cardRect.width;
    const ch = cardRect.height;

    let x = Math.round((vw - cw) / 2);
    let y = Math.round((vh - ch) / 2);

    if (targetRect) {
      const gap = 10;
      const menuRect = inMenu ? menuEl.getBoundingClientRect() : null;
      const sideLeftX = menuRect ? menuRect.left - gap - cw : -1;
      if (inMenu && sideLeftX >= VIEWPORT_PAD) {
        x = sideLeftX;
        y = targetRect.top;
      } else {
        const fitsBelow = targetRect.bottom + gap + ch <= vh - VIEWPORT_PAD;
        const fitsAbove = targetRect.top - gap - ch >= VIEWPORT_PAD;
        if (fitsBelow) {
          y = targetRect.bottom + gap;
        } else if (fitsAbove) {
          y = targetRect.top - gap - ch;
        } else {
          // Place in whichever vertical half has more room, clamped below
          const spaceBelow = vh - targetRect.bottom;
          const spaceAbove = targetRect.top;
          y = spaceBelow >= spaceAbove ? targetRect.bottom + gap : targetRect.top - gap - ch;
        }
        x = targetRect.left + (targetRect.width - cw) / 2;
      }
    }

    const maxX = Math.max(VIEWPORT_PAD, vw - cw - VIEWPORT_PAD);
    const maxY = Math.max(VIEWPORT_PAD, vh - ch - VIEWPORT_PAD);
    const clampedX = Math.max(VIEWPORT_PAD, Math.min(maxX, Math.round(x)));
    const clampedY = Math.max(VIEWPORT_PAD, Math.min(maxY, Math.round(y)));

    cardEl.style.left = `${clampedX}px`;
    cardEl.style.top = `${clampedY}px`;
  }

  function renderStep() {
    if (!open || !cardEl) return;
    const step = TUTORIAL_STEPS[currentStep];
    const total = TUTORIAL_STEPS.length;

    if (step.openMoreMenu) {
      Deck.setMoreMenu?.(true);
      tutorialOpenedMenu = true;
    } else if (tutorialOpenedMenu) {
      Deck.setMoreMenu?.(false);
      tutorialOpenedMenu = false;
    }

    countEl.textContent = `${currentStep + 1} / ${total}`;
    titleEl.textContent = String(step.title || '');
    bodyEl.textContent = String(step.body || '');

    backBtn.disabled = currentStep === 0;
    nextBtn.textContent = currentStep === total - 1 ? 'Finish' : 'Next';

    positionTutorial();
  }

  function nextStep() {
    if (!open) return;
    if (currentStep >= TUTORIAL_STEPS.length - 1) {
      closeTutorial({ markSeen: true });
      return;
    }
    currentStep += 1;
    renderStep();
  }

  function prevStep() {
    if (!open || currentStep <= 0) return;
    currentStep -= 1;
    renderStep();
  }

  function getFocusableButtons() {
    if (!cardEl) return [];
    return [...cardEl.querySelectorAll('button:not(:disabled)')].filter((el) => isElementVisible(el));
  }

  function onKeyDown(e) {
    if (!open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeTutorial({ markSeen: true });
      return;
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      nextStep();
      return;
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      prevStep();
      return;
    }
    if (e.key === 'Enter') {
      const active = document.activeElement;
      if (active === backBtn || active === skipBtn || active === closeBtn || active === nextBtn) {
        return; // Let native button click handle it
      }
      e.preventDefault();
      e.stopPropagation();
      nextStep();
      return;
    }
    if (e.key === 'Tab') {
      const focusables = getFocusableButtons();
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && (document.activeElement === first || !cardEl.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !cardEl.contains(document.activeElement))) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  function onResize() {
    if (open) positionTutorial();
  }

  function startTutorial(stepIndex = 0) {
    if (isCleanView()) return false;
    ensureOverlay();
    if (!open) {
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      document.addEventListener('keydown', onKeyDown, true);
      window.addEventListener('resize', onResize);
    }
    const idx = Number.isFinite(Number(stepIndex)) ? Math.max(0, Math.min(TUTORIAL_STEPS.length - 1, Math.trunc(Number(stepIndex)))) : 0;
    currentStep = idx;
    open = true;
    overlayEl.hidden = false;
    renderStep();
    nextBtn?.focus();
    return true;
  }

  function closeTutorial({ markSeen = true } = {}) {
    if (!open) return;
    open = false;
    if (overlayEl) overlayEl.hidden = true;
    if (tutorialOpenedMenu) {
      Deck.setMoreMenu?.(false);
      tutorialOpenedMenu = false;
    }
    document.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('resize', onResize);
    if (markSeen) markTutorialSeen();
    const canFocusPrev =
      previousFocus &&
      document.contains(previousFocus) &&
      !previousFocus.closest('[hidden]') &&
      isElementVisible(previousFocus);
    const focusTarget = canFocusPrev
      ? previousFocus
      : [document.getElementById('btn-more'), document.getElementById('btn-tutorial-top')].find((el) =>
          isElementVisible(el)
        );
    if (focusTarget && typeof focusTarget.focus === 'function') {
      try {
        focusTarget.focus();
      } catch {}
    }
    previousFocus = null;
  }

  function isTutorialOpen() {
    return open;
  }

  Deck.TUTORIAL_STEPS = TUTORIAL_STEPS;
  Deck.startTutorial = startTutorial;
  Deck.closeTutorial = closeTutorial;
  Deck.isTutorialOpen = isTutorialOpen;
  Deck.isTutorialSeen = isTutorialSeen;
})();
