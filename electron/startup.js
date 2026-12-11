(function () {
  "use strict";

  const body = document.body;
  const progress = document.getElementById("startup-progress");
  const track = document.querySelector(".progress-track");
  const message = document.getElementById("status");
  const percent = document.getElementById("progress-percent");
  const query = new URLSearchParams(window.location.search);
  const initialMessage = String(query.get("starting") || "Preparing your Workbench...").slice(0, 120);

  let displayed = 8;
  let checkpoint = 8;
  let ceiling = 18;
  let phase = "starting";
  let previousTime = performance.now();

  if (message) message.textContent = initialMessage;

  function render() {
    const rounded = Math.max(8, Math.min(100, Math.round(displayed)));
    if (progress) progress.style.width = `${displayed}%`;
    if (track) track.setAttribute("aria-valuenow", String(rounded));
    if (percent) percent.textContent = phase === "error" ? "Needs attention" : `${rounded}%`;
  }

  function animate(now) {
    const elapsed = Math.max(0, Math.min(100, now - previousTime));
    previousTime = now;
    if (displayed < checkpoint) {
      displayed = Math.min(checkpoint, displayed + Math.max(0.22, (checkpoint - displayed) * 0.12));
    } else if (phase === "starting" && displayed < ceiling - 0.35) {
      displayed = Math.min(ceiling - 0.35, displayed + elapsed * 0.0024);
    }
    render();
    requestAnimationFrame(animate);
  }

  const startupApi = Object.freeze({
    setStage(value) {
      const state = value && typeof value === "object" ? value : {};
      const nextCheckpoint = Math.max(8, Math.min(100, Number(state.progress) || 8));
      const nextCeiling = Math.max(nextCheckpoint, Math.min(100, Number(state.ceiling) || nextCheckpoint));
      checkpoint = Math.max(checkpoint, nextCheckpoint);
      ceiling = Math.max(ceiling, nextCeiling);
      phase = state.phase === "error" ? "error" : state.phase === "ready" ? "ready" : "starting";
      body.dataset.phase = phase;
      if (message && typeof state.label === "string") message.textContent = state.label.slice(0, 120);
      if (checkpoint >= 100) displayed = 100;
      render();
    },
    leave() {
      body.dataset.phase = "leaving";
    },
  });
  window.HashiWorkbenchStartup = startupApi;

  render();
  requestAnimationFrame(animate);
})();
