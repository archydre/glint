const positions = new Map();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function hexToRgb(hex) {
  const clean = String(hex || '#3b82f6').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const num = Number.parseInt(full, 16);
  if (!Number.isFinite(num)) return '59, 130, 246';
  return `${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}`;
}

export async function setActivityOverlay(debuggerApi, tabId, { active = true, mode = null, label = 'IA ativa', colorHex = '#3b82f6', glowEnabled = true, fadeAfterMs = 1500 } = {}) {
  try {
    const rgb = hexToRgb(colorHex);
    const effectiveMode = mode || (active ? 'active' : 'done');
    const response = await debuggerApi.sendCommand({ tabId }, 'Runtime.evaluate', {
      expression: `(${function (effectiveMode, label, colorHex, rgb, glowEnabled, fadeAfterMs) {
        const attr = 'data-glint-glow';
        const styleId = 'glint-glow-style';
        let overlay = document.querySelector('[' + attr + ']');
        if (!glowEnabled) {
          overlay?.remove();
          return false;
        }
        if (!document.getElementById(styleId)) {
          const style = document.createElement('style');
          style.id = styleId;
          style.textContent = `
            @keyframes glintEdgePulse {
              0%, 100% {
                box-shadow: inset 0 0 22px 4px rgba(var(--bd-rgb), 0.34), inset 0 0 3px 1.5px rgba(var(--bd-rgb), 0.82);
              }
              50% {
                box-shadow: inset 0 0 38px 8px rgba(var(--bd-rgb), 0.56), inset 0 0 5px 2px rgba(var(--bd-rgb), 0.96);
              }
            }
            @keyframes glintEdgeStandby {
              0%, 100% {
                box-shadow: inset 0 0 18px 3px rgba(var(--bd-rgb), 0.22), inset 0 0 2px 1px rgba(var(--bd-rgb), 0.58);
              }
              50% {
                box-shadow: inset 0 0 24px 4px rgba(var(--bd-rgb), 0.30), inset 0 0 3px 1px rgba(var(--bd-rgb), 0.72);
              }
            }
            @keyframes glintDotBlink {
              0%, 100% { opacity: 1; transform: scale(1); }
              50% { opacity: 0.45; transform: scale(0.82); }
            }
          `;
          (document.head || document.documentElement).appendChild(style);
        }
        if (!overlay) {
          overlay = document.createElement('div');
          overlay.setAttribute(attr, 'true');
          overlay.setAttribute('aria-hidden', 'true');
          Object.assign(overlay.style, {
            position: 'fixed',
            inset: '0',
            pointerEvents: 'none',
            zIndex: '2147483646',
            opacity: '0',
            transition: 'opacity 360ms ease',
            animation: 'glintEdgePulse 2.2s ease-in-out infinite',
            boxSizing: 'border-box',
          });
          const badge = document.createElement('div');
          badge.setAttribute('data-glint-badge', 'true');
          Object.assign(badge.style, {
            position: 'fixed',
            top: '10px',
            left: '50%',
            transform: 'translateX(-50%)',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '7px',
            padding: '5px 12px',
            borderRadius: '999px',
            background: 'rgba(13, 17, 23, 0.86)',
            color: '#f3f6fa',
            font: '600 11px/1.2 ui-sans-serif, system-ui, -apple-system, sans-serif',
            letterSpacing: '0.01em',
            backdropFilter: 'blur(8px)',
            boxShadow: '0 4px 16px rgba(0,0,0,0.28)',
            pointerEvents: 'none',
            whiteSpace: 'nowrap',
            maxWidth: '75vw',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          });
          const dot = document.createElement('span');
          dot.setAttribute('data-glint-dot', 'true');
          Object.assign(dot.style, {
            width: '7px',
            height: '7px',
            borderRadius: '50%',
            flexShrink: '0',
            animation: 'glintDotBlink 1.3s ease-in-out infinite',
          });
          const text = document.createElement('span');
          text.setAttribute('data-glint-badge-text', 'true');
          badge.append(dot, text);
          overlay.appendChild(badge);
          document.documentElement.appendChild(overlay);
        }
        overlay.style.setProperty('--bd-rgb', rgb);
        const badge = overlay.querySelector('[data-glint-badge]');
        const dot = overlay.querySelector('[data-glint-dot]');
        const text = overlay.querySelector('[data-glint-badge-text]');
        if (badge) badge.style.border = `1px solid rgba(${rgb}, 0.55)`;
        if (dot) dot.style.background = colorHex;
        if (text && label) text.textContent = label;

        clearTimeout(window.__aiGlowFadeTimer);
        if (effectiveMode === 'active') {
          overlay.style.animation = 'glintEdgePulse 2.2s ease-in-out infinite';
          if (dot) { dot.style.animation = 'glintDotBlink 1.3s ease-in-out infinite'; dot.style.opacity = '1'; }
          overlay.style.opacity = '1';
        } else if (effectiveMode === 'standby') {
          overlay.style.animation = 'glintEdgeStandby 3.6s ease-in-out infinite';
          if (dot) { dot.style.animation = 'none'; dot.style.opacity = '0.85'; }
          overlay.style.opacity = '1';
        } else {
          overlay.style.animation = 'glintEdgeStandby 3.6s ease-in-out infinite';
          if (dot) { dot.style.animation = 'none'; dot.style.opacity = '0.9'; }
          if ((Number(fadeAfterMs) || 0) <= 0) {
            overlay.style.opacity = '0';
          } else {
            overlay.style.opacity = '1';
            window.__aiGlowFadeTimer = setTimeout(() => {
              overlay.style.opacity = '0';
            }, Math.max(0, fadeAfterMs));
          }
        }
        return true;
      }.toString()})(${JSON.stringify(effectiveMode)},${JSON.stringify(label)},${JSON.stringify(colorHex)},${JSON.stringify(rgb)},${Boolean(glowEnabled)},${Number(fadeAfterMs) || 0})`,
      returnByValue: true,
    });
    return response.result?.value === true;
  } catch {
    return false;
  }
}

export async function nodeCenter(debuggerApi, tabId, uid) {
  const backendNodeId = Number(uid);
  if (!Number.isSafeInteger(backendNodeId) || backendNodeId <= 0) throw new Error('uid must come from a fresh browser_snapshot.');
  const response = await debuggerApi.sendCommand({ tabId }, 'DOM.getBoxModel', { backendNodeId });
  const quad = response?.model?.content;
  if (!Array.isArray(quad) || quad.length < 8) throw new Error('The target has no visible page coordinates. Take a fresh snapshot.');
  return { x: (quad[0] + quad[2] + quad[4] + quad[6]) / 4, y: (quad[1] + quad[3] + quad[5] + quad[7]) / 4 };
}

export async function showPointer(debuggerApi, tabId, x, y, pressed = false, colorHex = '#ff6a00') {
  try {
    const rgb = hexToRgb(colorHex);
    const response = await debuggerApi.sendCommand({ tabId }, 'Runtime.evaluate', {
      expression: `(${function (x, y, pressed, colorHex, rgb) {
        const name = 'data-glint-pointer';
        let marker = document.querySelector('[' + name + ']');
        if (!marker) {
          marker = document.createElement('div');
          marker.setAttribute(name, 'true');
          marker.setAttribute('aria-hidden', 'true');
          Object.assign(marker.style, {
            position: 'fixed', width: '22px', height: '22px', boxSizing: 'border-box',
            borderRadius: '50%', pointerEvents: 'none',
            zIndex: '2147483647', transform: 'translate(-50%, -50%)',
            transition: 'left 120ms linear, top 120ms linear, opacity 240ms ease',
          });
          document.documentElement.appendChild(marker);
        }
        marker.style.border = `3px solid ${colorHex}`;
        marker.style.boxShadow = `0 0 0 5px rgba(${rgb}, .18)`;
        marker.style.left = x + 'px'; marker.style.top = y + 'px';
        marker.style.background = pressed ? colorHex : `rgba(${rgb}, .18)`;
        marker.style.opacity = '1';
        if (pressed) {
          const ripple = document.createElement('div');
          ripple.setAttribute('data-glint-pointer', 'ripple');
          ripple.setAttribute('aria-hidden', 'true');
          Object.assign(ripple.style, {
            position: 'fixed', left: x + 'px', top: y + 'px', width: '16px', height: '16px',
            borderRadius: '50%', border: `2px solid ${colorHex}`, pointerEvents: 'none',
            zIndex: '2147483647', transform: 'translate(-50%, -50%) scale(1)', opacity: '0.85',
            transition: 'transform 320ms ease-out, opacity 320ms ease-out',
          });
          document.documentElement.appendChild(ripple);
          requestAnimationFrame(() => {
            ripple.style.transform = 'translate(-50%, -50%) scale(2.8)';
            ripple.style.opacity = '0';
          });
          setTimeout(() => ripple.remove(), 350);
        }
        clearTimeout(window.__aiPointerTimer);
        window.__aiPointerTimer = setTimeout(() => marker.style.opacity = '0', 4000);
        return true;
      }.toString()})(${JSON.stringify(x)},${JSON.stringify(y)},${Boolean(pressed)},${JSON.stringify(colorHex)},${JSON.stringify(rgb)})`,
      returnByValue: true,
    });
    return response.result?.value === true;
  } catch { return false; }
}

export async function movePointer(debuggerApi, tabId, x, y, options = {}) {
  const start = positions.get(tabId) || { x, y };
  const steps = options.steps ?? 8;
  const colorHex = options.colorHex || '#ff6a00';
  let visible = false;
  for (let i = 1; i <= steps; i++) {
    await options.check?.();
    const point = { x: start.x + (x - start.x) * i / steps, y: start.y + (y - start.y) * i / steps };
    visible = await showPointer(debuggerApi, tabId, point.x, point.y, Boolean(options.buttons), colorHex);
    await debuggerApi.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved', ...point, button: options.buttons ? 'left' : 'none', buttons: options.buttons || 0,
    });
    positions.set(tabId, point);
    if (steps > 1) await sleep(16);
  }
  return visible;
}

export async function clickAt(debuggerApi, tabId, x, y, delayMs = 80, options = {}) {
  const colorHex = options.colorHex || '#ff6a00';
  const visible = await movePointer(debuggerApi, tabId, x, y, options);
  if (delayMs) await sleep(delayMs);
  await options.check?.();
  const button = options.button || 'left';
  for (let count = 1; count <= (options.clickCount || 1); count++) {
    await showPointer(debuggerApi, tabId, x, y, true, colorHex);
    await debuggerApi.sendCommand({ tabId }, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, buttons: button === 'right' ? 2 : 1, clickCount: count });
    try { await options.check?.(); }
    finally {
      await debuggerApi.sendCommand({ tabId }, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, buttons: 0, clickCount: count });
      await showPointer(debuggerApi, tabId, x, y, false, colorHex);
    }
  }
  return visible;
}

export const noteDuration = (text) => 4000 + Math.min(3000, String(text).length * 25);

// Short agent comment. Lives outside <body>, is aria-hidden and ignores the mouse, so it never affects the page under test.
export async function showNote(debuggerApi, tabId, text, { colorHex = '#3b82f6', title = 'IA' } = {}) {
  try {
    const response = await debuggerApi.sendCommand({ tabId }, 'Runtime.evaluate', {
      expression: `(${function (text, title, colorHex, duration) {
        const attr = 'data-glint-notes';
        let stack = document.querySelector('[' + attr + ']');
        if (!stack) {
          stack = document.createElement('div');
          stack.setAttribute(attr, 'true');
          stack.setAttribute('aria-hidden', 'true');
          Object.assign(stack.style, {
            position: 'fixed', right: '18px', bottom: '18px', zIndex: '2147483646', pointerEvents: 'none',
            display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '8px', maxWidth: 'min(320px, 80vw)',
          });
          document.documentElement.appendChild(stack);
        }
        // Shown again after a page load only if that load removed it.
        if (stack.lastElementChild?.textContent === text) return true;
        const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
        const note = document.createElement('div');
        Object.assign(note.style, {
          display: 'flex', alignItems: 'baseline', gap: '8px', padding: '8px 13px', borderRadius: '12px', boxSizing: 'border-box',
          background: 'rgba(13, 17, 23, 0.86)', color: '#f3f6fa', border: `1px solid ${colorHex}8c`,
          font: '500 12.5px/1.4 ui-sans-serif, system-ui, -apple-system, sans-serif', textAlign: 'left',
          backdropFilter: 'blur(8px)', boxShadow: '0 4px 16px rgba(0,0,0,0.28)', overflowWrap: 'anywhere',
          opacity: '0', transform: calm ? 'none' : 'translateY(6px)', transition: calm ? 'opacity 1ms' : 'opacity 220ms ease, transform 220ms ease',
        });
        const dot = document.createElement('span');
        Object.assign(dot.style, { width: '7px', height: '7px', borderRadius: '50%', background: colorHex, flexShrink: '0' });
        const body = document.createElement('span');
        body.textContent = text;
        note.title = title;
        note.append(dot, body);
        while (stack.children.length > 1) stack.firstElementChild.remove();
        stack.appendChild(note);
        void note.offsetWidth;
        note.style.opacity = '1'; note.style.transform = 'none';
        setTimeout(() => {
          note.style.opacity = '0';
          setTimeout(() => { note.remove(); if (!stack.children.length) stack.remove(); }, 260);
        }, duration);
        return true;
      }.toString()})(${JSON.stringify(text)},${JSON.stringify(title)},${JSON.stringify(colorHex)},${noteDuration(text)})`,
      returnByValue: true,
    });
    return response.result?.value === true;
  } catch { return false; }
}
