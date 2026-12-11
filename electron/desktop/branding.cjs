'use strict';

function workbenchDisplayText(value) {
  return String(value || '')
    .replaceAll('Aptenra', 'Workbench')
    .replaceAll('能智能工', ' Workbench')
    .replaceAll('小能', 'Workbench')
    .replaceAll('アップテンラ', 'Workbench').trim();
}

module.exports = {
  workbenchDisplayText,
};
