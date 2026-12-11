import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyRosterLayout } from '../../../shared/roster_layout_contract.js';
import {
  addRosterGroup,
  materializeRosterDraft,
  moveRosterMembers,
  projectAgentMembers,
} from '../roster/rosterPolicy.js';

import {
  controlPanelGroupLabels,
  controlPanelPreview,
  controlPanelSections,
  moveControlPanelAgentToGroup,
  normalizeControlPanelArrangement,
  normalizeControlPanelDensity,
  selectControlPanelAgents,
} from './controlPanelPolicy.js';

test('control panel cards only project the lightweight preview index', () => {
  const state={
    messages:[{text:'full transcript must not be read'}],
    previewSummary:{preview:'indexed summary',time:42,role:'assistant'},
  };
  assert.deepEqual(controlPanelPreview(state),{
    text:'indexed summary',time:42,role:'assistant',
  });
  assert.deepEqual(controlPanelPreview({
    messages:[{text:'full transcript is not a card data source'}],
  }), { text:'',time:null,role:null });
});

test('control panel filtering and density defaults stay deterministic', () => {
  const agents=[
    {id:'b',displayName:'Beta',isActive:true,online:false},
    {id:'a',displayName:'Alpha',isActive:true,online:true},
  ];
  assert.deepEqual(
    selectControlPanelAgents(agents,{}, {status:'active'}).map(agent => agent.id),
    ['a','b'],
  );
  assert.equal(normalizeControlPanelDensity('unknown'),'compact');
  assert.equal(normalizeControlPanelDensity('standard'),'standard');
  assert.equal(normalizeControlPanelArrangement('unknown'),'grouped');
  assert.equal(normalizeControlPanelArrangement('sorted'),'sorted');
});

test('grouped display preserves saved roster order while global sorting remains meaningful', () => {
  const agents = [
    { id: 'a', agent_lifecycle_id: 'creation-a', displayName: 'Alpha', isActive: true, online: true },
    { id: 'b', agent_lifecycle_id: 'creation-b', displayName: 'Beta', isActive: true, online: true },
    { id: 'c', agent_lifecycle_id: 'creation-c', displayName: 'Gamma', isActive: true, online: true },
  ];
  const memberId = (agentId) => projectAgentMembers(agents, 'scope').find(member => member.subjectId === agentId).id;
  let layout = addRosterGroup(emptyRosterLayout('scope'), 'research', 'Research');
  layout = addRosterGroup(layout, 'empty', 'Empty');
  layout = materializeRosterDraft(layout, projectAgentMembers(agents, 'scope'));
  layout = moveRosterMembers(layout, [memberId('a'), memberId('b')], 'research');
  layout.groups[0].member_ids.reverse();

  const globallySorted = selectControlPanelAgents(agents, {}, { sort: 'name' });
  assert.deepEqual(globallySorted.map((agent) => agent.id), ['a', 'b', 'c']);
  assert.deepEqual(
    controlPanelSections(globallySorted, layout, 'Ungrouped')
      .flatMap((section) => section.agents.map((agent) => agent.id)),
    ['b', 'a', 'c'],
    'grouped display follows the deliberate saved group/member order',
  );
  assert.equal(controlPanelSections(agents, layout, 'Ungrouped').some((section) => section.id === 'empty'), false);
  assert.equal(
    controlPanelSections(agents, layout, 'Ungrouped', { includeEmpty: true })
      .some((section) => section.id === 'empty'),
    true,
  );

  const labels = controlPanelGroupLabels(agents, layout, 'Ungrouped');
  assert.equal(labels.get('a'), 'Research');
  assert.equal(labels.get('c'), 'Ungrouped');
});

test('quick grouping moves one Agent across groups, appends it, and does not mutate the saved layout', () => {
  const agents = [
    { id: 'a', agent_lifecycle_id: 'creation-a', displayName: 'Alpha' },
    { id: 'b', agent_lifecycle_id: 'creation-b', displayName: 'Beta' },
    { id: 'new', agent_lifecycle_id: 'creation-new', displayName: 'New Agent' },
  ];
  const memberId = (agentId) => projectAgentMembers(agents, 'scope').find(member => member.subjectId === agentId).id;
  let layout = addRosterGroup(emptyRosterLayout('scope'), 'one', 'One');
  layout = addRosterGroup(layout, 'two', 'Two');
  layout = materializeRosterDraft(layout, projectAgentMembers(agents.slice(0, 2), 'scope'));
  layout = moveRosterMembers(layout, [memberId('a')], 'one');
  layout = moveRosterMembers(layout, [memberId('b')], 'two');
  const before = JSON.stringify(layout);

  const moved = moveControlPanelAgentToGroup(layout, agents, 'a', 'two');
  assert.deepEqual(moved.groups.find((group) => group.id === 'two').member_ids,
    [memberId('b'), memberId('a')]);
  assert.equal(JSON.stringify(layout), before);
  assert.equal(moveControlPanelAgentToGroup(moved, agents, 'a', 'two'), moved,
    'dropping inside the current group is a no-op');

  const materializedNewAgent = moveControlPanelAgentToGroup(moved, agents, 'new', 'one');
  assert.deepEqual(materializedNewAgent.groups.find((group) => group.id === 'one').member_ids,
    [memberId('new')]);
});
