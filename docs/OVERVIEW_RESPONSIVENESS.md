# Independent Agent overview reads

The sidebar previously waited for its canonical overview, instance health, full
Agent roster and scheduler before displaying any new details. Switching Agents
also cleared previously loaded details.

The Workbench overview proxy now offers core, status and jobs sections in addition
to the unchanged default combined response. Core forwards only the authoritative
single-Agent overview. Status uses the authenticated roster and health; missing
or inaccessible Agents never receive a synthesized status. Jobs preserves the
scheduler's permissions, revisions and rejection. Projection logic is shared with
the compatibility response.

The real sidebar polls each section independently. A slow status or scheduler
cannot hide available Workzone, prompt or usage data. Its mounted-panel cache
retains at most 24 Agents and is cleared on connection changes or unmount. Agent
and connection switches fence late responses. Known details survive a transient
read failure with a visible refresh error. Rejected permissions remove the
affected section; rejection of core prevents late sections from restoring denied
details. This cache contains read snapshots, not action authority; existing
revision, owner and target checks still guard writes.

Connection-grace caches distinguish section query parameters. Visibility cadence,
non-overlap within each section, hidden display suspension and command behavior
remain governed by the existing policies.

Validation: real React/proxy integration holds the roster response while prompt
and job data become available; Agent reentry shows its own cached details and
connection changes clear them. Additional cases cover transient failures and
core-versus-job permission rejection. Offline cache tests distinguish all three
sections. Related server, management, unread, visibility and cadence checks pass
113 tests with no skips. New section checks are included in the response CI gate.

Actual NP before/after visible readiness measurements and final frozen build
qualification are tracked separately. A small idle three-Agent NP measurement is
not evidence of production 24-Agent latency or natural busy-load percentiles.
