/** Browser views never own PAO primary or native Engine Session bindings. */
function newerRecord(candidate, current) {
  if (!current) return true;
  const candidateGeneration = candidate.state.contextGeneration;
  const currentGeneration = current.state.contextGeneration;
  if (candidate.state.sessionId === current.state.sessionId
      && candidateGeneration !== currentGeneration) return candidateGeneration > currentGeneration;
  return Number(candidate.sequence || 0) >= Number(current.sequence || 0);
}

export class SessionViews {
  constructor() {
    this.namespaces=new Map();this.version=0;this.listeners=new Set();this.pending=false;this.recordSequence=0;
  }
  subscribe = callback => { this.listeners.add(callback);return () => this.listeners.delete(callback); };
  snapshot = () => this.version;
  changed() {
    this.version+=1;
    if (this.pending) return;
    this.pending=true;
    queueMicrotask(() => { this.pending=false;for(const listener of this.listeners) listener(); });
  }
  space(namespace) {
    if (!this.namespaces.has(namespace)) {
      this.namespaces.set(namespace,{ selected:new Map(),records:new Map() });
      if(this.namespaces.size>8) this.namespaces.delete(this.namespaces.keys().next().value);
    }
    return this.namespaces.get(namespace);
  }
  remember(namespace,agent,state) {
    if (!state?.sessionId || !Number.isSafeInteger(state.contextGeneration)) return;
    const space=this.space(namespace),key=JSON.stringify([agent,state.sessionId,state.contextGeneration]);
    if(space.records.get(key)?.state===state) return;
    space.records.set(key,{ agent,state,sequence:++this.recordSequence });
    if(space.records.size>256) {
      for(const [oldKey,row] of space.records) {
        if(oldKey!==key && !row.state.isTyping && space.selected.get(row.agent)!==row.state.sessionId) {
          space.records.delete(oldKey);break;
        }
      }
    }
    this.changed();
  }
  select(namespace,agent,sessionId) { this.space(namespace).selected.set(agent,sessionId); }
  selected(namespace,agent) { return this.space(namespace).selected.get(agent) || ''; }
  get(namespace,agent,sessionId,generation) {
    const records=[...this.space(namespace).records.values()];
    let latest;
    for (const row of records) {
      if (row.agent !== agent || row.state.sessionId !== sessionId
          || (generation != null && row.state.contextGeneration !== generation)) continue;
      if (newerRecord(row,latest)) latest=row;
    }
    return latest?.state;
  }
  latest(namespace,agents=[]) {
    const allowed=agents.length ? new Set(agents) : null;
    const space=this.space(namespace),latest=new Map();
    for (const row of space.records.values()) {
      if (allowed && !allowed.has(row.agent)) continue;
      const selected=space.selected.get(row.agent);
      if (selected && row.state.sessionId !== selected) continue;
      const previous=latest.get(row.agent);
      if (newerRecord(row,previous)) {
        latest.set(row.agent,row);
      }
    }
    return Object.fromEntries([...latest].map(([agent,row]) => [agent,row.state]));
  }
  all(namespace,visible) {
    for (const [agent,state] of Object.entries(visible)) this.remember(namespace,agent,state);
    const latest=new Map();
    for (const row of this.space(namespace).records.values()) {
      const key=JSON.stringify([row.agent,row.state.sessionId]);
      if(newerRecord(row,latest.get(key))) latest.set(key,row);
    }
    const records=[...latest.values()];
    for (const [agent,state] of Object.entries(visible)) {
      if (!state.sessionId) records.push({ agent,state });
    }
    return records.map(row => [row.agent,row.state]);
  }
}
