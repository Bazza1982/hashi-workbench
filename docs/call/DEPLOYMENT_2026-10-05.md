# HASHI2 deployment through the normal Workbench

The user instructed deployment to HASHI2 and acceptance through their ordinary
Workbench on 2026-10-05. The earlier separate preview and synthetic media runs
remain development evidence, not physical acceptance.

Frontend Connector owns call transport and presentation. The shared HASHI2
Functions generation is already adopted. This deployment integrates the reviewed
call branch with the current Workbench source, preserving its newer model metadata
behavior and all unrelated local work. Protected HASHI Core is unchanged.

The ordinary Windows service, URL, connection registry and user data stay the
deployment owners. Its ignored `.env` enables `HASHI_WORKBENCH_CALL=1` with
`HASHI_WORKBENCH_CALL_CONNECTIONS=hashi2`. Availability and new-call admission
enforce that scope; existing call cleanup remains available. Other connections
continue through their existing Phone path. The service reads the opt-in on
startup, so its normal boot path retains the feature after a service restart.

The focused scope test failed before the fix because another connection remained
enabled. It checks both availability and actual proxy admission, then verifies
that an existing session can still end. Related call, Phone, command-picker and
model-metadata checks and the production build are required before adoption.

Deployment adoption and a start/end handshake through the ordinary Workbench
are recorded separately from actual microphone, speaker, camera and conversation
acceptance. Physical acceptance remains open until the user tests that entry.
