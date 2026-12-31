# HASHI Workbench 2.0.0-beta.1 · Public Beta

Start with a local Canvas, then connect a HASHI instance when you want
Agents to participate. This beta ships as source. It includes no prebuilt
installer and does not update existing installations automatically.

## Try it locally

With Git and Node.js 22 or 24 installed, run the following from the directory
where you want to keep the project.

```sh
git clone https://github.com/Bazza1982/hashi-workbench.git
cd hashi-workbench
git switch --detach v2.0.0-beta.1
npm ci
npm run dev
```

Open the local address printed by Vite. Create a Canvas and add a card to
check that the workspace is working. For Chat, connect a running
[HASHI](https://github.com/Bazza1982/HASHI) instance in Settings using its
address and shared token. Keep the token out of screenshots and bug reports.
Use a branch checkout for development or branch-based updates.

## What to explore

- **Steering** — Send long `/steer` instructions with attachments through Chat on a compatible HASHI instance.
- **Local state** — Saves flush JSON before publication and preserve corrupt files separately for diagnosis.
- **Chat** — Switch between Agents, search conversations, save drafts
  and attach files. Read cached conversations while disconnected.
- **Canvas** — Link tasks, approvals and files, then use HAL blocks to
  describe when a connected Agent should act.
- **Files and audio** — Preview shared files and replay saved readings
  without generating the audio again.
- **Operations** — Open Remote Diagnostics even when the Agent is offline.
  Review the update and recovery guide before updating an existing installation.

## Known limitations

- On iPhone, the Pinyin candidate bar can go blank in Chat. Try composing in
  Notes and pasting the result. Check the text before sending. Please add
  reproducible examples to [issue #98](https://github.com/Bazza1982/hashi-workbench/issues/98).
- Simple Mode, the built-in browser and Live Captions are hidden in this
  beta. A previously saved Simple Mode layout opens Chat instead.

[User guide](https://github.com/Bazza1982/hashi-workbench/blob/v2.0.0-beta.1/docs/USER_GUIDE.md)
· [Updates and recovery](https://github.com/Bazza1982/hashi-workbench/blob/v2.0.0-beta.1/docs/SELF_UPDATE.md)
· [Licence scope](https://github.com/Bazza1982/hashi-workbench/blob/v2.0.0-beta.1/LICENSE_SCOPE.md)
· [Private security reporting](https://github.com/Bazza1982/hashi-workbench/blob/v2.0.0-beta.1/SECURITY.md)
