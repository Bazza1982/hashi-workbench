import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallLauncher } from './callLauncher.js';

test('Phone and video entrances keep their transports independent', async () => {
  const actions=[];
  const call={enabled:true,route:{route:'call',call_ready:true,camera_available:true},
    prepareMedia:options=>actions.push(['unlock',options]),
    startDirect:(...args)=>actions.push(['call',...args]),
    readRoute:()=>{throw Error('a ready route must not be refreshed');}};
  const phone={capability:{available:true,protocol_version:'1.0'},canStart:true,
    startCall:()=>actions.push(['phone'])};
  const launcher=createCallLauncher({call,phone,activeAgentId:'arale'});

  await launcher.startCall();
  assert.deepEqual(actions,[['phone']],'the Phone control owns /phone');

  actions.length=0;
  await launcher.startDirectCall();
  assert.deepEqual(actions,[
    ['unlock',{camera:true}],
    ['call','arale',true],
  ],'the video control owns /call');
});

test('an unknown direct Call route keeps the video entrance hidden until discovery confirms readiness', async () => {
  const actions=[];
  const call={enabled:true,route:null,
    readRoute:async agentId=>{actions.push(['route',agentId]);return {call_ready:true,camera_available:true};},
    prepareMedia:options=>actions.push(['unlock',options]),
    startDirect:(...args)=>actions.push(['call',...args])};
  const phone={capability:{available:true,protocol_version:'1.0'},canStart:true,
    startCall:()=>actions.push(['phone'])};
  const launcher=createCallLauncher({call,phone,activeAgentId:'arale'});
  assert.equal(launcher.callConfigured,false);
  assert.equal(launcher.canStartDirect,false);

  await launcher.startCall();
  assert.deepEqual(actions,[['phone']],'Phone must not inspect or enter /call');

  actions.length=0;
  assert.equal(await launcher.startDirectCall(),false);
  assert.deepEqual(actions,[],'a hidden unresolved entrance must not initiate route discovery or media');
});

test('an unavailable video route never falls back to Phone', async () => {
  const actions=[];
  const call={enabled:true,route:{call_ready:false},
    prepareMedia:()=>actions.push('unlock'),startDirect:()=>actions.push('call'),
    launchFailed:()=>actions.push('launch-failed')};
  const phone={capability:{available:true,protocol_version:'1.0'},canStart:true,
    startCall:()=>actions.push('phone')};
  const launcher=createCallLauncher({call,phone,activeAgentId:'arale'});
  assert.equal(await launcher.startDirectCall(),false);
  assert.deepEqual(actions,[]);
});

test('a direct Call launch failure is reported without starting Phone', async () => {
  const failure=Error('direct failed'),actions=[];
  const call={enabled:true,route:{call_ready:true},
    prepareMedia:options=>actions.push(['unlock',options]),
    startDirect:async()=>{actions.push('call');throw failure;},
    launchFailed:(error,agentId)=>actions.push(['failed',error,agentId])};
  const phone={capability:{available:true,protocol_version:'1.0'},canStart:true,
    startCall:()=>actions.push('phone')};
  const launcher=createCallLauncher({call,phone,activeAgentId:'arale'});
  assert.equal(await launcher.startDirectCall(),false);
  assert.deepEqual(actions,[
    ['unlock',{camera:true}],
    'call',
    ['failed',failure,'arale'],
  ]);
});

test('Phone remains independent when direct Call is unavailable', async () => {
  const actions=[];
  const call={enabled:false,route:{call_ready:false},startDirect:()=>actions.push('call')};
  const phone={capability:{available:true,protocol_version:'1.0'},canStart:true,
    startCall:()=>actions.push('phone')};
  const launcher=createCallLauncher({call,phone,activeAgentId:'arale'});
  await launcher.startCall();
  assert.deepEqual(actions,['phone']);
});

test('Phone and direct Call expose independent availability', () => {
  const phone={capability:{available:true,protocol_version:'1.0'},canStart:true};
  const unavailablePhone={capability:{available:false},canStart:false};
  const call={enabled:true,route:{route:'call',call_ready:true,camera_available:false}};

  let launcher=createCallLauncher({call,phone,activeAgentId:'arale'});
  assert.equal(launcher.phoneConfigured,true);
  assert.equal(launcher.callConfigured,true);
  assert.equal(launcher.canStart,true);
  assert.equal(launcher.canStartDirect,true,'camera absence degrades a ready /call to audio without changing routes');

  launcher=createCallLauncher({call:{...call,stage:'connecting'},phone,activeAgentId:'arale'});
  assert.equal(launcher.phoneConfigured,true);
  assert.equal(launcher.callConfigured,true);
  assert.equal(launcher.canStart,false);
  assert.equal(launcher.canStartDirect,false);

  launcher=createCallLauncher({call:{...call,route:{...call.route,busy:true}},phone,activeAgentId:'arale'});
  assert.equal(launcher.canStart,false);
  assert.equal(launcher.canStartDirect,false,'an existing call in another client blocks new dialing');

  launcher=createCallLauncher({call:{enabled:null},phone,activeAgentId:'arale'});
  assert.equal(launcher.phoneConfigured,true);
  assert.equal(launcher.callConfigured,false);
  assert.equal(launcher.canStart,true,'unknown /call availability must not block /phone');
  assert.equal(launcher.canStartDirect,false);

  launcher=createCallLauncher({call,phone:unavailablePhone,activeAgentId:'arale'});
  assert.equal(launcher.phoneConfigured,false);
  assert.equal(launcher.callConfigured,true);
  assert.equal(launcher.canStart,false);
  assert.equal(launcher.canStartDirect,true);

  launcher=createCallLauncher({call:{enabled:true,route:null},phone:unavailablePhone,activeAgentId:'arale'});
  assert.equal(launcher.phoneConfigured,false);
  assert.equal(launcher.callConfigured,false,'an unresolved direct route stays hidden until readiness is confirmed');
  assert.equal(launcher.canStart,false);
  assert.equal(launcher.canStartDirect,false);
});

test('a wired, idle entrance starts its product directly instead of opening setup', async () => {
  const actions=[];
  const call={enabled:true,route:{call_ready:true},
    prepareMedia:options=>actions.push(['unlock',options]),
    startDirect:(...args)=>actions.push(['call',...args])};
  const phone={capability:{available:true,protocol_version:'1.0'},canStart:true,
    startCall:()=>actions.push('phone-start')};
  const translation={capability:{available:true,protocol_version:'1.0'},canStart:true};
  const launcher=createCallLauncher({call,phone,translation,activeAgentId:'arale',
    onOpenSetup:entry=>actions.push(['setup',entry]),
    onOpenTranslation:()=>{actions.push('translation-direction');return {next:'translation_setup'};}});

  await launcher.openEntry('phone');
  assert.deepEqual(actions,['phone-start'],'the ready Phone entrance starts the call, not its setup panel');
  actions.length=0;

  await launcher.openEntry('call');
  assert.deepEqual(actions,[['unlock',{camera:true}],['call','arale',true]],
    'the ready video entrance starts the call, not its setup panel');
  actions.length=0;

  const result=launcher.openEntry('translate');
  assert.deepEqual(actions,['translation-direction'],'the ready interpretation entrance never opens setup');
  assert.deepEqual(result,{next:'translation_setup'},
    'interpretation still opens its direction/setup step after the entrance starts');
});

test('an unwired entrance opens its setup panel; a wired but busy one keeps its start protection', () => {
  const actions=[];
  const setup=(entry,agent,options)=>actions.push(['setup',entry,agent,options]);
  const launcher=createCallLauncher({
    call:{enabled:false,route:null},
    phone:{capability:{available:false},canStart:false},
    translation:{canStart:false},
    activeAgentId:'arale',onOpenSetup:setup,
  });

  launcher.openEntry('phone');
  launcher.openEntry('call');
  launcher.openEntry('translate');
  assert.deepEqual(actions,[
    ['setup','phone','arale',{busy:false}],
    ['setup','call','arale',{busy:false}],
    ['setup','translate','arale',{busy:false}],
  ],'an unwired service opens its own setup panel instead of being dead');

  actions.length=0;
  const wired=createCallLauncher({
    call:{enabled:true,route:{call_ready:true},startDirect:()=>actions.push('call-start')},
    phone:{capability:{available:true,protocol_version:'1.0'},canStart:true,
      startCall:()=>actions.push('phone-start')},
    translation:{capability:{available:true,protocol_version:'1.0'},canStart:true},
    activeAgentId:'arale',onOpenSetup:setup,
  });
  const blocked=wired.openEntry('phone','arale',{blocked:true});
  assert.deepEqual(actions,[],
    'a wired entrance that is blocked neither starts media nor opens its setup panel');
  assert.deepEqual(blocked,{ok:false,reason:'media_busy',entrypoint:'phone'},
    'a wired but busy entrance reports why nothing started');

  const busy=createCallLauncher({
    call:{enabled:true,route:{call_ready:true,busy:true},startDirect:()=>actions.push('call-start')},
    phone:{capability:{available:true,protocol_version:'1.0'},canStart:true,
      startCall:()=>actions.push('phone-start')},
    translation:{capability:{available:true,protocol_version:'1.0'},canStart:true},
    activeAgentId:'arale',onOpenSetup:setup,
  });
  assert.deepEqual([
    busy.openEntry('phone'),busy.openEntry('call'),busy.openEntry('translate'),
  ],[
    {ok:false,reason:'media_busy',entrypoint:'phone'},
    {ok:false,reason:'media_busy',entrypoint:'call'},
    {ok:false,reason:'media_busy',entrypoint:'translate'},
  ],'media already in use is a busy answer, never a setup panel for a wired service');
  assert.deepEqual(actions,[],'a busy wired entrance starts nothing and opens no setup');
});

test('either control returns to an existing call without changing its transport or owner', async () => {
  const actions=[];
  const call={active:true,scope:{agent_id:'arale'},context:{camera_available:true},
    returnToCall:()=>actions.push('return'),enableVideo:()=>actions.push('camera')};
  const launcher=createCallLauncher({call,phone:{startCall:()=>actions.push('phone')},
    activeAgentId:'other',onOpenAgent:id=>actions.push(id)});

  await launcher.startDirectCall('other');
  await launcher.startCall('other');
  assert.deepEqual(actions,['arale','return','arale','return']);
  assert.equal(launcher.phoneActive,false);
  assert.equal(launcher.directActive,true);
});

test('opening another Agent never invokes the previous Agent transport', async () => {
  const actions=[];
  const phone={capability:{available:true,protocol_version:'1.0'},canStart:true,
    startCall:()=>actions.push('phone')};
  const call={enabled:true,route:{call_ready:true},
    startDirect:()=>actions.push('call')};
  let launcher=createCallLauncher({call,phone,activeAgentId:'arale',onOpenAgent:id=>actions.push(id)});

  await launcher.startCall('other');
  assert.deepEqual(actions,['other']);

  actions.length=0;
  launcher=createCallLauncher({call,phone,activeAgentId:'arale',onOpenAgent:id=>actions.push(id)});
  await launcher.startDirectCall('other');
  assert.deepEqual(actions,['other']);
});
