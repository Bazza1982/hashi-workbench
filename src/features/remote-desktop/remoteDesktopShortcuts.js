export const REMOTE_DESKTOP_SHORTCUT_GROUPS = Object.freeze([
  {
    labelKey: 'shortcutGroupKeys',
    shortcuts: [
      ['enter', 'Enter', ['Enter']],
      ['tab', 'Tab', ['Tab']],
      ['escape', 'Escape', ['Escape']],
      ['backspace', 'Backspace', ['Backspace']],
      ['delete', 'Delete', ['Delete']],
      ['arrow_up', '↑', ['ArrowUp']],
      ['arrow_down', '↓', ['ArrowDown']],
      ['arrow_left', '←', ['ArrowLeft']],
      ['arrow_right', '→', ['ArrowRight']],
      ['page_up', 'Page ↑', ['PageUp']],
      ['page_down', 'Page ↓', ['PageDown']],
    ],
  },
  {
    labelKey: 'shortcutGroupEdit',
    shortcuts: [
      ['ctrl_a', 'Ctrl + A', ['ControlLeft', 'KeyA']],
      ['ctrl_c', 'Ctrl + C', ['ControlLeft', 'KeyC']],
      ['ctrl_x', 'Ctrl + X', ['ControlLeft', 'KeyX']],
      ['ctrl_v', 'Ctrl + V', ['ControlLeft', 'KeyV']],
      ['ctrl_z', 'Ctrl + Z', ['ControlLeft', 'KeyZ']],
      ['ctrl_y', 'Ctrl + Y', ['ControlLeft', 'KeyY']],
      ['ctrl_f', 'Ctrl + F', ['ControlLeft', 'KeyF']],
      ['ctrl_s', 'Ctrl + S', ['ControlLeft', 'KeyS']],
    ],
  },
  {
    labelKey: 'shortcutGroupWindows',
    shortcuts: [
      ['alt_tab', 'Alt + Tab', ['AltLeft', 'Tab']],
      ['ctrl_alt_tab', 'Ctrl + Alt + Tab', ['ControlLeft', 'AltLeft', 'Tab']],
      ['win_tab', 'Win + Tab', ['MetaLeft', 'Tab']],
      ['alt_f4', 'Alt + F4', ['AltLeft', 'F4']],
      ['win_d', 'Win + D', ['MetaLeft', 'KeyD']],
      ['win_l', 'Win + L', ['MetaLeft', 'KeyL']],
      ['win_e', 'Win + E', ['MetaLeft', 'KeyE']],
      ['win_r', 'Win + R', ['MetaLeft', 'KeyR']],
      ['win_shift_s', 'Win + Shift + S', ['MetaLeft', 'ShiftLeft', 'KeyS']],
      ['ctrl_shift_escape', 'Ctrl+Shift+Esc', ['ControlLeft', 'ShiftLeft', 'Escape']],
      ['shift_f10', 'Shift + F10', ['ShiftLeft', 'F10']],
    ],
  },
]);

const shortcuts = new Map(REMOTE_DESKTOP_SHORTCUT_GROUPS.flatMap(group => group.shortcuts.map(([id, label, keys]) => [id, { id, label, keys }])));

// The one-click row the desktop panel carries: the actions a pointer user
// reaches for constantly. Every id must exist in the catalogue above; the
// cold shortcuts stay in the dropdown.
export const REMOTE_DESKTOP_QUICK_SHORTCUTS = Object.freeze([
  'alt_tab', 'win_l', 'win_d', 'alt_f4', 'ctrl_shift_escape',
  'ctrl_c', 'ctrl_v', 'page_up', 'page_down',
]);

export function remoteDesktopShortcut(id) {
  return shortcuts.get(id) || null;
}

export function desktopShortcutEvents(id) {
  const shortcut = shortcuts.get(id);
  if (!shortcut) return [];
  // Win + L is a secure attention sequence: Windows ignores a synthesized
  // Win+L and the L types into the focused window, so the worker locks through
  // LockWorkStation() instead of pressing the two keys.
  if (id === 'win_l') return [{ kind: 'reset' }, { kind: 'lock' }];
  return [
    { kind: 'reset' },
    ...shortcut.keys.map(key => ({ kind: 'key_down', key })),
    ...shortcut.keys.slice().reverse().map(key => ({ kind: 'key_up', key })),
  ];
}

const sameIdentity = (a, b) => Boolean(a && b && a.epoch === b.epoch && a.sessionId === b.sessionId && a.lease === b.lease);

export async function sendRemoteDesktopShortcut(client, id) {
  const events = desktopShortcutEvents(id);
  const keyCount = events.length === 2 && events[1].kind === 'lock' ? 1 : (events.length - 1) / 2;
  if (!events.length || keyCount < 1) return { status: 'rejected', confirmed: 0, rejected: 0, unknown: 0, total: 0 };
  const origin = typeof client.controlIdentity === 'function' ? client.controlIdentity() : null;
  const stillBound = () => !origin || sameIdentity(client.controlIdentity?.(), origin);
  const settle = event => new Promise(resolve => {
    let settled = false;
    const done = outcome => { if (settled) return; settled = true; resolve(outcome); };
    const accepted = client.input(event, done, origin);
    if (!accepted) done('rejected');
  });

  // reset first: clears any previously stuck key/mouse state.
  const resetOutcome = await settle(events[0]);
  if (resetOutcome === 'rejected' || !stillBound()) {
    return { status: 'rejected', confirmed: 0, rejected: keyCount, unknown: 0, total: keyCount };
  }

  const downs = events.slice(1, 1 + keyCount);
  const ups = events.slice(1 + keyCount);
  const keyOutcomes = new Array(keyCount).fill('unknown');
  let pressed = 0;
  for (let i = 0; i < keyCount; i++) {
    if (!stillBound()) {
      keyOutcomes[i] = 'rejected';
      break;
    }
    const outcome = await settle(downs[i]);
    keyOutcomes[i] = outcome;
    if (outcome === 'confirmed') {
      pressed += 1;
    } else {
      if (outcome === 'unknown') pressed += 1; // may have been pressed on remote
      break;
    }
  }

  // Always release every key that was (or may have been) pressed, in reverse
  // press order. Never call ups.slice(-0) when pressed === 0.
  let releaseFailed = false;
  if (pressed > 0) {
    for (const up of ups.slice(-pressed)) {
      if (!stillBound()) {
        releaseFailed = true;
        break;
      }
      const upOutcome = await settle(up);
      if (upOutcome !== 'confirmed') releaseFailed = true;
    }
    if (releaseFailed && stillBound()) {
      await settle({ kind: 'reset' });
    }
  }

  const confirmed = keyOutcomes.filter(o => o === 'confirmed').length;
  const rejected = keyOutcomes.filter(o => o === 'rejected').length;
  const unknown = keyCount - confirmed - rejected;
  const status = confirmed === keyCount && !releaseFailed ? 'confirmed'
    : confirmed > 0 ? 'partial'
      : rejected > 0 ? 'rejected' : 'unknown';
  return { status, confirmed, rejected, unknown, total: keyCount };
}

/** @deprecated Use the Remote Desktop names. */
export const DESKTOP_SHORTCUT_GROUPS = REMOTE_DESKTOP_SHORTCUT_GROUPS;
export const sendDesktopShortcut = sendRemoteDesktopShortcut;
