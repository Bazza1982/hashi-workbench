# Desktop inactive-Agent preference

Owner: Workbench client presentation. HASHI remains authoritative for Agent lifecycle.

The control-panel home page exposes the existing “Show inactive Agents in the chat list” checkbox below search and Filters. It receives the same App/Controller value and action as mobile Settings and the desktop chat sidebar; the existing preference key and persistence remain unchanged. All labels come from the existing UI language catalogue, including its frozen-locale fallbacks.

This preference controls the chat list. Control-panel management cards retain their independent status filter so inactive Agents remain manageable. Offline, stopped, unhealthy and disabled are not interchangeable lifecycle states. A change here does not activate, stop or delete an Agent.

The real ControlPanel React regression exercises the direct entry before expanding Filters and verifies the value passed to the shared setting owner. Existing Controller and conversation-policy coverage verifies persistence and chat-list filtering. Source, build identity, running service adoption and physical-device observations remain separate evidence.
