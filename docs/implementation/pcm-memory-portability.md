# Workbench memory portability

Open Control Panel → System settings → Memory portability. In Simple Mode, open Settings → Privacy → Memory portability. The selected HASHI connection and Agent are shown above both actions.

- Import accepts JSON, ZIP, Markdown and TXT from the file picker or drag and drop. You can also paste memory text. Review the additions, duplicates, conflicts and blocked entries before confirming. If HASHI reports a changed revision or an expired plan, preview the same source again. The import is a merge. Workbench shows the server’s outcome totals and displays the reviewed entries again when those totals confirm the same plan.
- Export previews the selected Agent’s long-term memory and Memory+. Persona and system instructions are optional. HCC is a derived context cache outside the PCM Exchange v1.0 export contract. Check the redaction and omission notices before downloading `hashi-pcm-export.json` or copying the text. A preview and its download share the same snapshot.

HASHI owns the [PCM Exchange v1.0 contract](https://github.com/Bazza1982/HASHI/blob/main/docs/PCM_EXCHANGE_V1.md). Workbench forwards the three exchange routes through its existing instance connection guard. It passes the backend's preview revision and plan token with the same input on confirmation. The interface can show text from the export’s redacted messages when the response has no dedicated text field. Uploads and previews live in the Settings view, and their request bodies bypass the general request-content observer. The routes work with a reachable local HASHI service without contacting another AI provider.

Targeted verification uses an isolated loopback mock of the backend API.

```text
npm run test:pcm-exchange
npm run test:guards
npm run build
```
