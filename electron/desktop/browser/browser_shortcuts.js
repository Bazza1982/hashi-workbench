"use strict";

function browserShortcut(input) {
  if (!input || input.type !== "keyDown") return null;
  const key = String(input.key || "").toLowerCase();
  const command = input.control === true || input.meta === true;
  const shift = input.shift === true;
  const alt = input.alt === true;

  if (alt && !command && ["left", "arrowleft"].includes(key)) {
    return { action: "back" };
  }
  if (alt && !command && ["right", "arrowright"].includes(key)) {
    return { action: "forward" };
  }
  if (alt && !command && key === "home") return { action: "home" };
  if (!command && key === "f5") return { action: shift ? "hard_reload" : "reload" };
  if (!command && key === "f6") return { action: "focus_address" };
  if (!command) return null;

  if (key === "l") return { action: "focus_address" };
  if (key === "t") return { action: shift ? "reopen_closed_tab" : "new_tab" };
  if (key === "n" && shift) return { action: "new_private_tab" };
  if (key === "w") return { action: "close_tab" };
  if (key === "r") return { action: shift ? "hard_reload" : "reload" };
  if (key === "f") return { action: "find" };
  if (key === "h") return { action: "history" };
  if (key === "j") return { action: "downloads" };
  if (key === "d") return { action: "bookmark_page" };
  if (key === "o" && shift) return { action: "bookmarks" };
  if (key === "b" && shift) return { action: "toggle_bookmark_bar" };
  if (key === "tab") return { action: shift ? "previous_tab" : "next_tab" };
  if (key === "pagedown") {
    return { action: shift ? "move_tab_right" : "next_tab" };
  }
  if (key === "pageup") {
    return { action: shift ? "move_tab_left" : "previous_tab" };
  }
  if (["+", "="].includes(key)) return { action: "zoom_in" };
  if (["-", "_"].includes(key)) return { action: "zoom_out" };
  if (key === "0") return { action: "zoom_reset" };
  if (/^[1-9]$/u.test(key)) {
    return { action: "activate_tab", index: key === "9" ? -1 : Number(key) - 1 };
  }
  return null;
}

module.exports = {
  browserShortcut,
};
