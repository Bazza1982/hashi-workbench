export const ANNOUNCEMENT_MAX_ITEMS = 100;
export const ANNOUNCEMENT_MAX_CHARACTERS = 2000;

// These are the pre-existing ticker messages, retained until the owner edits them.
export const DEFAULT_ANNOUNCEMENTS = Object.freeze([
  '"A bridge connects knowledge; knowledge opens the future."',
  '「橋」は「知」を繋ぎ、「知」は未来を拓く。',
  '"A bridge connects knowledge, and knowledge opens the future."',
  '「桥」连接知识，知识开拓未来。',
  '「橋」連接知識，知識開拓未來。',
  '「다리」는 지식을 이어주고, 지식은 미래를 열어준다。',
  '„Brücke" verbindet Wissen, und Wissen erschließt die Zukunft.',
  "« Le pont relie la connaissance, et la connaissance ouvre l'avenir. »",
  '«Мост» соединяет знания, а знания открывают будущее.',
  '.«الجسر» يربط المعرفة، والمعرفة تفتح المستقبل',
]);

export function normalizeAnnouncementMessages(value) {
  if (!Array.isArray(value) || value.length > ANNOUNCEMENT_MAX_ITEMS) {
    throw new TypeError('Announcement list is invalid.');
  }
  return value.map(item => {
    if (typeof item !== 'string') throw new TypeError('Announcement must be text.');
    const text = item.trim();
    if (!text || [...text].length > ANNOUNCEMENT_MAX_CHARACTERS || /[\u0000-\u001f\u007f]/u.test(text)) {
      throw new TypeError('Announcement text is invalid.');
    }
    return text;
  });
}
