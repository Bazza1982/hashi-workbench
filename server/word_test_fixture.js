import JSZip from 'jszip';

export async function createSyntheticDocxFixture({ features = true, macro = false } = {}) {
  const zip = new JSZip();
  const mainContentType = macro
    ? 'application/vnd.ms-word.document.macroEnabled.main+xml'
    : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="${mainContentType}"/>
  <Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
</Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`);
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p><w:r><w:t>Synthetic Word document</w:t></w:r></w:p>
    ${features ? '<w:p><w:ins><w:r><w:t>Tracked insertion</w:t></w:r></w:ins></w:p><w:altChunk r:id="rIdAlt"/>' : ''}
  </w:body>
</w:document>`);
  zip.file('word/settings.xml', `<?xml version="1.0" encoding="UTF-8"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  ${features ? '<w:documentProtection w:edit="readOnly" w:enforcement="1"/>' : ''}
</w:settings>`);
  zip.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${features ? '<Relationship Id="rIdExternal" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://external.invalid/document" TargetMode="External"/>' : ''}
</Relationships>`);

  if (features) {
    zip.file('word/header1.xml', '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p/></w:hdr>');
    zip.file('word/footer1.xml', '<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p/></w:ftr>');
    zip.file('word/comments.xml', '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>');
    zip.file('word/footnotes.xml', '<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>');
    zip.file('word/media/image1.png', Buffer.from('SYNTHETIC-INERT-IMAGE', 'utf8'));
    zip.file('word/embeddings/object1.bin', Buffer.from('SYNTHETIC-INERT-EMBEDDED-OBJECT', 'utf8'));
    zip.file('word/activeX/activeX1.bin', Buffer.from('SYNTHETIC-INERT-ACTIVEX', 'utf8'));
    zip.file('customXml/item1.xml', '<synthetic>inventory only</synthetic>');
  }
  if (macro) {
    zip.file('word/vbaProject.bin', Buffer.from('SYNTHETIC-INERT-WORD-VBA', 'utf8'));
  }
  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}
