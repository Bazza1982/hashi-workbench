const now = Date.parse('2026-12-11T22:10:00.000Z');
// Every surface addresses a file by its id, and the shared contract only builds a URL for a real v4 UUID,
// so the fixture must hand out ids of that shape or the download control renders an empty href.
const uuidFor = short => `00000000-0000-4000-8000-${String(short).replace(/[^0-9a-f]/gi, '').padStart(12, '0')}`;
const make = (id, name, kind, size, agent) => ({file_id: uuidFor(id), name, size, preview_kind: kind, available: true, content_status: 'ready', retention: 'manual', created_at: new Date(now).toISOString(), event_at: new Date(now).toISOString(), origins: [{agent_name: agent, direction: 'received', timestamp: new Date(now).toISOString(), message_id: 'msg-' + id}], favorite: false, duration_ms: 0, folder: null, trashed_at: null, matches: []});
export const files = [
  make('f-1', 'launch-hero-shot-final-final-v3.png', 'image', 2441200, 'Angie'),
  make('f-2', 'quarterly-report-2026-q4-signed.pdf', 'document', 881233, 'Chloe'),
  make('f-3', 'voice-note-from-shenzhen-branch.mp3', 'audio', 4219933, 'Angie'),
  make('f-4', 'board-deck-assets.zip', 'archive', 18400211, 'Kai'),
  make('f-5', 'warehouse-photo-0815.jpg', 'image', 3312880, 'Chloe'),
  make('f-6', 'meeting-minutes-november.docx', 'document', 58211, 'Angie'),
  make('f-7', 'product-shot-ultrawide.webp', 'image', 998211, 'Kai'),
  make('f-8', 'training-clip-intro.mp4', 'video', 44102332, 'Shen'),
  make('f-9', 'invoice-2026-1188.pdf', 'document', 122331, 'Chloe'),
  make('f-10', 'site-survey-gif-preview.gif', 'image', 221993, 'Kai'),
  make('f-11', 'podcast-episode-12-master.mp3', 'audio', 22119003, 'Shen'),
  make('f-12', 'legacy-export-archive-2025.zip', 'archive', 55112993, 'Chloe')
];
export const imageCount = files.filter((file) => file.preview_kind === 'image').length;
export const library = {library_version: 1, device_offline: false, files, total: files.length, library_total: files.length, folders: [], saved_views: [], sync: [], unindexed: 4, storage: {used_bytes: 152233001, limit_bytes: 10737418240}, limits: {}, uploads: [], connections: [], agents: [{agent_id: 'a1', name: 'Angie'}], next_offset: null, search_complete: true, host_references: false, public_base_url: ''};
