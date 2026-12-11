# Media defaults and deployment

Owner: Frontend Connector. Workbench serves authenticated media transport and
presentation; HASHI Functions own Agents, model choices, Phone/Call and speech.

Call/video and Phone switches now default on when absent. An explicit off
remains effective. The example deployment and Windows service launcher agree
with these defaults. The per-instance Call allowlist is empty by default;
feature readiness comes from the selected HASHI's qualified declaration and
credentials, rather than a hard-coded HASHI3 restriction. Browser permissions
and explicit microphone/camera user actions still apply.

The actual daily Workbench service was updated with a paired release derived
from its previously running production release. Stable compiled UI, desktop
and chat behavior were retained; unrelated pending checkout changes were not
used to rebuild the deployed UI. The durable service points to the new release,
and the previous release remains available for rollback.

The paired release's 55 focused checks pass. Actual service tests on HASHI3
cover file microphone capture, STT/PAO/answer/TTS playback, camera preview and
cloud observation, Phone WebRTC/remote playback/cleanup, recording capability
and default speech playback. Public availability is enabled for HASHI3/HASHI4.
HASHI4's source/configuration/isolated dependencies are prepared; user reboot
and post-reboot live validation are separate from this Workbench deployment.
Physical device quality and human listening are not inferred from test devices.

Operational evidence is retained in the HASHI3 ignored media repair state;
the HASHI decision and repair documents record default/off persistence,
installation dependencies, source promotion and running adoption separately.
