export async function verifyCurrentChatPanel(page, { timeout = 30_000 } = {}) {
  // Retained non-current Agent panels intentionally remain mounted and hidden.
  const current = page.locator('.telegram-layout:visible .chat-search-live:not([hidden])');
  await current.first().waitFor({ state: 'visible', timeout });
  if (await current.count() !== 1) throw new Error('Expected exactly one current chat panel.');
  const chat = current.locator('.panel .chat');
  const composer = current.locator('.panel .composer-field textarea');
  await chat.waitFor({ state: 'visible', timeout });
  await composer.waitFor({ state: 'visible', timeout });
}
