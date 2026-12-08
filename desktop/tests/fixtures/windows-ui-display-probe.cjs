'use strict';

const { app, screen } = require('electron');
const { writeFileSync } = require('node:fs');

app.setPath('userData', app.commandLine.getSwitchValue('user-data-dir'));

app.whenReady().then(() => {
  const describe = ({ id, bounds }) => ({ id, bounds });
  const primary = describe(screen.getPrimaryDisplay());
  const displays = screen.getAllDisplays().map(describe);
  writeFileSync(app.commandLine.getSwitchValue('agentdeck-display-probe-output'), JSON.stringify({ primary, displays }));
  app.exit(0);
}).catch(error => {
  console.error('[Windows UI Displays]', error);
  app.exit(1);
});
