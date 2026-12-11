import React from 'react';
import {createRoot} from 'react-dom/client';
import {FileLibraryMode} from '../../src/features/fileshare/FileLibraryMode.jsx';
import {FileLibraryPlayer} from '../../src/features/fileshare/FileLibraryMedia.jsx';
import {fileLibraryText} from '../../src/features/fileshare/fileLibraryText.js';
import {library} from './fileshareCompactData.js';

window.__fileshareFixture = library;
const params = new URLSearchParams(location.search);
const language = params.get('lang') || 'en';
const root = createRoot(document.getElementById('root'));
if (params.get('mode') === 'player') {
  root.render(<FileLibraryPlayer request={{file: {file_id: 'f-bad', name: 'remote-voice.mp3'}, start: 0}} text={fileLibraryText(language)} />);
} else {
  root.render(<FileLibraryMode initialLibrary={library} language={language} agents={[]} connectionId="fixture" onBack={() => {}} />);
}
